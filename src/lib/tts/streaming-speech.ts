import type { Locale } from '@/lib/i18n/messages';
import {
  cleanTextForSpeech,
  fetchFemaleSpeechAudioAsync,
  resolveSpeechLanguage,
  speakTextWithFemaleVoice,
  stopActiveSpeech,
} from './speech';

const SENTENCE_END_CHARS = new Set(['。', '！', '？', '!', '?', '\n', '；', ';']);
const MIN_SENTENCE_CHARS = 10;
const SOFT_SPLIT_CHARS = 110;

/**
 * Splits newly streamed snapshot text into speakable sentence segments while preserving
 * unconsumed trailing words until a natural sentence boundary arrives (or `flushAll=true`).
 */
export function extractReadySentences(
  snapshot: string,
  consumedLength: number,
  flushAll = false
): { sentences: string[]; nextConsumedLength: number } {
  if (!snapshot || snapshot.length <= consumedLength) {
    return { sentences: [], nextConsumedLength: Math.min(consumedLength, snapshot.length) };
  }

  const sentences: string[] = [];
  let cursor = consumedLength;
  let scan = cursor;

  while (scan < snapshot.length) {
    const ch = snapshot[scan]!;
    const segLen = scan - cursor + 1;
    const isHardBoundary = SENTENCE_END_CHARS.has(ch);
    const isSoftBoundary =
      segLen >= SOFT_SPLIT_CHARS && (ch === '，' || ch === ',' || ch === '、' || ch === '：');

    if (isHardBoundary || isSoftBoundary) {
      // Avoid splitting numbered list prefixes like "1." or "2."
      const isDecimalOrBullet =
        ch === '.' &&
        scan > 0 &&
        /\d/.test(snapshot[scan - 1]!) &&
        (scan + 1 >= snapshot.length || /[\d\s]/.test(snapshot[scan + 1]!));

      if (!isDecimalOrBullet && segLen >= MIN_SENTENCE_CHARS) {
        const rawSeg = snapshot.slice(cursor, scan + 1).trim();
        const speakable = cleanTextForSpeech(rawSeg);
        if (speakable) {
          sentences.push(rawSeg);
        }
        cursor = scan + 1;
      }
    }
    scan += 1;
  }

  if (flushAll && cursor < snapshot.length) {
    const tail = snapshot.slice(cursor).trim();
    const speakable = cleanTextForSpeech(tail);
    if (speakable) {
      sentences.push(tail);
    }
    cursor = snapshot.length;
  }

  return { sentences, nextConsumedLength: cursor };
}

export type StreamingSentenceSpeaker = {
  /** Feed progressive snapshot text as `text_delta` arrives (handles round resets automatically). */
  pushSnapshot: (snapshot: string, round?: number) => void;
  /** Flush any remaining tail text once the final `result` arrives. */
  finish: (finalText: string) => void;
  /** Immediately halt speech playback and discard queued sentences (for Barge-in). */
  interrupt: () => void;
  readonly isSpeaking: () => boolean;
};

/**
 * Incremental sentence-buffered female TTS speaker with parallel lookahead MP3 prefetching:
 * starts reading the first sentence while Gemini is still streaming tokens, and prefetches
 * sentence N+1 while sentence N plays so transitions have near-zero gap.
 */
export function createStreamingSentenceSpeaker(options: {
  uiLocale: Locale;
  onSpeakingChange?: (speaking: boolean) => void;
}): StreamingSentenceSpeaker {
  let consumedLen = 0;
  let activeRound = -1;
  let aborted = false;
  let playing = false;
  let speakingNotified = false;
  const queue: string[] = [];

  const setSpeaking = (next: boolean) => {
    if (speakingNotified === next) return;
    speakingNotified = next;
    options.onSpeakingChange?.(next);
  };

  const prefetchSentence = (sentence: string) => {
    const cleaned = cleanTextForSpeech(sentence);
    if (!cleaned) return;
    const targetLang = resolveSpeechLanguage(cleaned, options.uiLocale);
    void fetchFemaleSpeechAudioAsync(cleaned, targetLang);
  };

  const pumpQueue = async () => {
    if (playing || aborted) return;
    if (queue.length === 0) {
      setSpeaking(false);
      return;
    }

    playing = true;
    setSpeaking(true);

    while (!aborted && queue.length > 0) {
      const nextSentence = queue.shift()!;
      // Lookahead prefetch the following sentence while the current one speaks!
      if (queue.length > 0) {
        prefetchSentence(queue[0]!);
      }
      await new Promise<void>((resolve) => {
        let done = false;
        const finishOne = () => {
          if (done) return;
          done = true;
          resolve();
        };
        void speakTextWithFemaleVoice({
          text: nextSentence,
          uiLocale: options.uiLocale,
          onEnd: finishOne,
          onError: finishOne,
        });
      });
    }

    playing = false;
    if (!aborted && queue.length === 0) {
      setSpeaking(false);
    }
  };

  const enqueueSentences = (items: string[]) => {
    if (aborted || items.length === 0) return;
    // Prefetch first item right away if nothing is playing yet
    if (!playing && queue.length === 0 && items[0]) {
      prefetchSentence(items[0]);
    }
    if (items[1]) {
      prefetchSentence(items[1]);
    }
    queue.push(...items);
    void pumpQueue();
  };

  return {
    pushSnapshot(snapshot: string, round = 0) {
      if (aborted) return;
      if (round !== activeRound) {
        activeRound = round;
        consumedLen = 0;
      }
      if (snapshot.length < consumedLen) {
        consumedLen = 0;
      }
      const { sentences, nextConsumedLength } = extractReadySentences(
        snapshot,
        consumedLen,
        false
      );
      consumedLen = nextConsumedLength;
      enqueueSentences(sentences);
    },

    finish(finalText: string) {
      if (aborted) return;
      const source = finalText || '';
      if (source.length < consumedLen) {
        consumedLen = 0;
      }
      const { sentences, nextConsumedLength } = extractReadySentences(
        source,
        consumedLen,
        true
      );
      consumedLen = nextConsumedLength;
      enqueueSentences(sentences);
    },

    interrupt() {
      aborted = true;
      queue.length = 0;
      playing = false;
      stopActiveSpeech();
      setSpeaking(false);
    },

    isSpeaking() {
      return speakingNotified;
    },
  };
}
