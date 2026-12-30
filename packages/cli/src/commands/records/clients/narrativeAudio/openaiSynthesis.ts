import { synthesizeOpenAiSpeech, type VoiceCloneReference } from '../../../ops/shared/audio/index.js';
import { type RecordCommandContext, RecordRuntimeError } from '../../runtime/types.js';
import { type SynthChunk, stripWavHeader } from './script.js';
import { assembleSynthesizedChunks, type SynthesisOutcome } from './synthesis.js';

export async function synthesizeWithOpenAiSpeech(options: {
  readonly chunks: readonly SynthChunk[];
  readonly endpoint: string;
  readonly model: string;
  readonly apiKey?: string | undefined;
  readonly storyRef?: VoiceCloneReference | undefined;
  readonly notesRef?: VoiceCloneReference | undefined;
  readonly ctx: RecordCommandContext;
}): Promise<SynthesisOutcome> {
  return assembleSynthesizedChunks({
    chunks: options.chunks,
    ctx: options.ctx,
    usageUnit: 'chars',
    synthesizeChunk: async (chunk, currentRate) => {
      const activeRef = chunk.isNotes ? options.notesRef : options.storyRef;
      let respBytes: Buffer;
      try {
        const resp = await synthesizeOpenAiSpeech({
          endpoint: options.endpoint,
          model: options.model,
          input: chunk.text,
          voice: chunk.voice,
          responseFormat: 'wav',
          apiKey: options.apiKey,
          references: activeRef ? [activeRef] : undefined,
          fetchImpl: options.ctx.fetchImpl,
          sleepFn: options.ctx.sleepFn,
        });
        respBytes = resp.bytes;
      } catch (err: unknown) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new RecordRuntimeError(detail);
      }

      const stripped = stripWavHeader(respBytes, currentRate);
      return {
        pcm: stripped.pcm,
        sampleRate: stripped.sampleRate,
        label: `${options.model}:${chunk.voice}`,
        usage: chunk.text.length,
      };
    },
  });
}
