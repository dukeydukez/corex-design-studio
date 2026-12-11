const mockCreate = jest.fn();

jest.mock('@anthropic-ai/sdk', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({ messages: { create: mockCreate } })),
}));
jest.mock('../../utils/db', () => ({
  __esModule: true,
  default: {
    agentExecution: { create: jest.fn() },
    agentLog: { create: jest.fn() },
  },
}));
jest.mock('../../utils/logger', () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { CreativeDirectorAgent } from '../01-CreativeDirector/CreativeDirectorAgent';
import { DesignGeneratorAgent } from '../02-DesignGenerator/DesignGeneratorAgent';
import { CopyWriterAgent } from '../03-CopyWriter/CopyWriterAgent';

// Mirrors the input built in routes/agentRoutes.ts
const routeInput = {
  designId: 'design-1',
  projectId: 'project-1',
  data: {
    designBriefing: 'Launch poster for a coffee roaster',
    canvasConfig: { format: 'instagram-portrait' },
    brandVoice: { tone: 'warm', audience: 'young professionals' },
    brandKit: { colors: ['#F37920'] },
    metrics: {},
    userPrompt: 'Make the headline punchy',
  },
};

const agents = [
  ['CreativeDirector', () => new CreativeDirectorAgent()],
  ['DesignGenerator', () => new DesignGeneratorAgent()],
  ['CopyWriter', () => new CopyWriterAgent()],
] as const;

const sentPrompt = (): string => mockCreate.mock.calls[0][0].messages[0].content;

describe.each(agents)('%s with route-shaped input', (_name, make) => {
  beforeEach(() =>
    mockCreate.mockReset().mockResolvedValue({
      content: [{ type: 'text', text: '{"ok": true}' }],
      usage: { input_tokens: 10, output_tokens: 5 },
    })
  );

  it('sends the real briefing to Claude, never "undefined"', async () => {
    await make().execute(routeInput);

    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(sentPrompt()).toContain('Launch poster for a coffee roaster');
    expect(sentPrompt()).not.toMatch(/undefined/);
  });

  it('passes the user prompt through', async () => {
    await make().execute(routeInput);
    expect(sentPrompt()).toContain('Make the headline punchy');
  });

  it('fails fast without calling Claude when there is no brief or prompt', async () => {
    const result = await make().execute({
      ...routeInput,
      data: { ...routeInput.data, designBriefing: '', userPrompt: '' },
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/brief/i);
    expect(mockCreate).not.toHaveBeenCalled();
  });
});

describe('chained input without a brief', () => {
  beforeEach(() =>
    mockCreate.mockReset().mockResolvedValue({
      content: [{ type: 'text', text: '{"ok": true}' }],
      usage: { input_tokens: 10, output_tokens: 5 },
    })
  );

  const chained = (data: Record<string, unknown>) => ({ designId: 'design-1', data });

  it('DesignGenerator runs on creative direction alone', async () => {
    const result = await new DesignGeneratorAgent().execute(
      chained({ creativeDirection: { mood: 'bold' }, format: 'story' })
    );

    expect(result.success).toBe(true);
    expect(sentPrompt()).toContain('"mood":"bold"');
    expect(sentPrompt()).not.toMatch(/undefined/);
  });

  it('CopyWriter runs on messaging angles alone', async () => {
    const result = await new CopyWriterAgent().execute(
      chained({ messagingAngles: ['Freshly roasted daily'] })
    );

    expect(result.success).toBe(true);
    expect(sentPrompt()).toContain('Freshly roasted daily');
    expect(sentPrompt()).not.toMatch(/undefined/);
  });
});
