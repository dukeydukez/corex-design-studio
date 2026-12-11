/**
 * Agent base class
 * Defines the interface and common functionality for all agents
 */

import Anthropic from '@anthropic-ai/sdk';
import prisma from '../../utils/db';
import logger from '../../utils/logger';
import { config as appConfig } from '../../config';
import { buildUserInstructions } from './agentContext';

// Rejected with a 400 by Claude Sonnet 5.5 and later models
const SAMPLING_PARAMS = new Set(['temperature', 'top_p', 'top_k']);

export interface AgentConfig {
  name: string;
  type: string;
  description: string;
  systemPrompt: string;
}

export interface AgentInput {
  designId: string;
  projectId?: string;
  data: Record<string, any>;
}

export interface AgentOutput {
  success: boolean;
  data?: Record<string, any>;
  error?: string;
  message?: string;
}

export abstract class Agent {
  protected config: AgentConfig;
  protected client: Anthropic;

  constructor(config: AgentConfig) {
    this.config = config;
    this.client = new Anthropic({
      apiKey: appConfig.ai.anthropic.apiKey,
    });
  }

  /**
   * Append the user's free-text prompt (if any) to an agent's prompt
   */
  protected withUserInstructions(prompt: string, data: Record<string, unknown>): string {
    const userPrompt = typeof data.userPrompt === 'string' ? data.userPrompt : undefined;
    return `${prompt}${buildUserInstructions(userPrompt)}`;
  }

  /**
   * Main execution method
   * To be implemented by subclasses
   */
  abstract execute(input: AgentInput): Promise<AgentOutput>;

  /**
   * Call Claude API
   * Handles token counting and cost tracking
   */
  protected async callClaude(
    messages: Array<{ role: 'user' | 'assistant'; content: string }>,
    options?: Record<string, unknown>
  ) {
    try {
      // Sampling params return a 400 on Claude Sonnet 5.5, so they are dropped.
      // Remaining options go first so they never replace the model, token cap,
      // system prompt or messages
      const safeOptions = Object.fromEntries(
        Object.entries(options ?? {}).filter(([key]) => !SAMPLING_PARAMS.has(key))
      );
      const response = await this.client.messages.create({
        ...safeOptions,
        model: appConfig.ai.anthropic.model,
        max_tokens: appConfig.ai.anthropic.maxTokens,
        system: this.config.systemPrompt,
        messages,
      });

      return response;
    } catch (error) {
      logger.error(`Agent ${this.config.name} API call failed`, { error });
      throw error;
    }
  }

  /**
   * Return the reply's text block.
   * Thinking is on by default on current models, so the first block can be an
   * empty thinking block: find the text by type, never by position.
   */
  protected firstText(response: Anthropic.Message): Anthropic.TextBlock {
    if (response.stop_reason === 'refusal') {
      throw new Error(`Claude declined this request (${this.config.name})`);
    }
    if (response.stop_reason === 'max_tokens') {
      throw new Error(
        `Claude's reply hit the token cap before finishing (${this.config.name}); raise ANTHROPIC_MAX_TOKENS`
      );
    }
    const block = response.content.find(
      (b): b is Anthropic.TextBlock => b.type === 'text'
    );
    if (!block) {
      throw new Error(`Claude returned no text (${this.config.name})`);
    }
    return block;
  }

  /**
   * Log agent execution to database
   */
  protected async logExecution(
    designId: string,
    input: AgentInput,
    output: AgentOutput,
    inputTokens: number,
    outputTokens: number,
    durationMs: number
  ) {
    try {
      const { inputPerMillion, outputPerMillion } = appConfig.ai.anthropic.pricing;
      const inputCost = (inputTokens / 1000000) * inputPerMillion;
      const outputCost = (outputTokens / 1000000) * outputPerMillion;
      const totalCost = inputCost + outputCost;

      await prisma.agentExecution.create({
        data: {
          agentName: this.config.name,
          agentType: this.config.type,
          designId,
          input,
          output,
          status: output.success ? 'completed' : 'failed',
          error: output.error,
          inputTokens,
          outputTokens,
          totalCost,
          durationMs,
        },
      });
    } catch (error) {
      logger.error(`Failed to log agent execution for ${this.config.name}`, { error });
    }
  }

  /**
   * Log agent activity
   */
  protected async log(level: 'info' | 'warn' | 'error' | 'debug', message: string, metadata?: any) {
    logger[level](`[${this.config.name}] ${message}`, metadata);

    try {
      await prisma.agentLog.create({
        data: {
          agentName: this.config.name,
          agentType: this.config.type,
          level,
          message,
          metadata: metadata || {},
        },
      });
    } catch (error) {
      logger.error(`Failed to log agent activity`, { error });
    }
  }
}
