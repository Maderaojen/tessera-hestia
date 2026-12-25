/**
 * A character of Chinese, Japanese or Korean, their punctuation and full-width
 * forms: as wide as it is tall, twice a Latin letter in a terminal. The one
 * range; what asks something narrower starts from it and says why. Not the
 * same question: which are ideographs or letters (textLikeness.ts).
 */
export const WIDE_CHAR = /[\u1100-\u11ff\u2e80-\u9fff\ua960-\ua97f\uac00-\ud7ff\uf900-\ufaff\uff00-\uffef\u{20000}-\u{3ffff}]/u;
