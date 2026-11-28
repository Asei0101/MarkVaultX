const KANA_DIGRAPH_TO_ROMAJI: Record<string, string> = {
  きゃ: 'kya',
  きゅ: 'kyu',
  きょ: 'kyo',
  しゃ: 'sya',
  しゅ: 'syu',
  しょ: 'syo',
  ちゃ: 'tya',
  ちゅ: 'tyu',
  ちょ: 'tyo',
  にゃ: 'nya',
  にゅ: 'nyu',
  にょ: 'nyo',
  ひゃ: 'hya',
  ひゅ: 'hyu',
  ひょ: 'hyo',
  みゃ: 'mya',
  みゅ: 'myu',
  みょ: 'myo',
  りゃ: 'rya',
  りゅ: 'ryu',
  りょ: 'ryo',
  ぎゃ: 'gya',
  ぎゅ: 'gyu',
  ぎょ: 'gyo',
  じゃ: 'zya',
  じゅ: 'zyu',
  じょ: 'zyo',
  ぢゃ: 'zya',
  ぢゅ: 'zyu',
  ぢょ: 'zyo',
  びゃ: 'bya',
  びゅ: 'byu',
  びょ: 'byo',
  ぴゃ: 'pya',
  ぴゅ: 'pyu',
  ぴょ: 'pyo',
  ふぁ: 'fa',
  ふぃ: 'fi',
  ふぇ: 'fe',
  ふぉ: 'fo',
  てぃ: 'ti',
  でぃ: 'di',
  うぃ: 'wi',
  うぇ: 'we',
  うぉ: 'wo',
  ゔぁ: 'va',
  ゔぃ: 'vi',
  ゔぇ: 've',
  ゔぉ: 'vo',
};

const KANA_MONO_TO_ROMAJI: Record<string, string> = {
  あ: 'a',
  い: 'i',
  う: 'u',
  え: 'e',
  お: 'o',
  か: 'ka',
  き: 'ki',
  く: 'ku',
  け: 'ke',
  こ: 'ko',
  さ: 'sa',
  し: 'si',
  す: 'su',
  せ: 'se',
  そ: 'so',
  た: 'ta',
  ち: 'ti',
  つ: 'tu',
  て: 'te',
  と: 'to',
  な: 'na',
  に: 'ni',
  ぬ: 'nu',
  ね: 'ne',
  の: 'no',
  は: 'ha',
  ひ: 'hi',
  ふ: 'hu',
  へ: 'he',
  ほ: 'ho',
  ま: 'ma',
  み: 'mi',
  む: 'mu',
  め: 'me',
  も: 'mo',
  や: 'ya',
  ゆ: 'yu',
  よ: 'yo',
  ら: 'ra',
  り: 'ri',
  る: 'ru',
  れ: 're',
  ろ: 'ro',
  わ: 'wa',
  を: 'wo',
  ん: 'n',
  が: 'ga',
  ぎ: 'gi',
  ぐ: 'gu',
  げ: 'ge',
  ご: 'go',
  ざ: 'za',
  じ: 'zi',
  ず: 'zu',
  ぜ: 'ze',
  ぞ: 'zo',
  だ: 'da',
  ぢ: 'zi',
  づ: 'zu',
  で: 'de',
  ど: 'do',
  ば: 'ba',
  び: 'bi',
  ぶ: 'bu',
  べ: 'be',
  ぼ: 'bo',
  ぱ: 'pa',
  ぴ: 'pi',
  ぷ: 'pu',
  ぺ: 'pe',
  ぽ: 'po',
  ゔ: 'vu',
  ぁ: 'a',
  ぃ: 'i',
  ぅ: 'u',
  ぇ: 'e',
  ぉ: 'o',
  ゃ: 'ya',
  ゅ: 'yu',
  ょ: 'yo',
  ゎ: 'wa',
};

/**
 * 全角英数・半角カナを NFKC 正規化し、カタカナをひらがな・小文字へ統一する。
 */
export function toHiragana(input: string): string {
  const normalized = input.normalize('NFKC').toLowerCase();
  let out = '';
  for (let i = 0; i < normalized.length; i += 1) {
    const code = normalized.charCodeAt(i);
    if (code >= 0x30a1 && code <= 0x30f6) {
      out += String.fromCharCode(code - 0x60);
    } else {
      out += normalized[i];
    }
  }
  return out;
}

/**
 * ひらがなを含む文字列をローマ字へ変換する。
 */
export function kanaToRomaji(
  hiragana: string,
  longVowelMode: 'repeat' | 'drop' | 'hyphen' = 'repeat',
): string {
  let out = '';
  for (let i = 0; i < hiragana.length; i += 1) {
    const ch = hiragana[i];

    if (ch === 'ー') {
      if (longVowelMode === 'hyphen') {
        out += '-';
      } else if (longVowelMode === 'repeat' && out.length > 0) {
        const last = out[out.length - 1];
        if (last === 'a' || last === 'i' || last === 'u' || last === 'e' || last === 'o') {
          out += last;
        }
      }
      continue;
    }

    if (ch === 'っ' && i + 1 < hiragana.length) {
      const nextPair = hiragana.slice(i + 1, i + 3);
      const nextRomaji =
        KANA_DIGRAPH_TO_ROMAJI[nextPair] ??
        KANA_MONO_TO_ROMAJI[hiragana[i + 1]] ??
        '';
      if (nextRomaji && /^[a-z]/.test(nextRomaji)) {
        out += nextRomaji[0];
        continue;
      }
    }

    const pair = hiragana.slice(i, i + 2);
    if (pair.length === 2 && KANA_DIGRAPH_TO_ROMAJI[pair]) {
      out += KANA_DIGRAPH_TO_ROMAJI[pair];
      i += 1;
      continue;
    }

    if (KANA_MONO_TO_ROMAJI[ch]) {
      out += KANA_MONO_TO_ROMAJI[ch];
      continue;
    }

    out += ch;
  }
  return out;
}

/**
 * ヘボン式・訓令式などのローマ字表記ゆらぎを統一する。
 */
export function normalizeRomaji(romaji: string): string {
  return romaji
    .replace(/nn/g, 'n')
    .replace(/shi/g, 'si')
    .replace(/chi/g, 'ti')
    .replace(/tsu/g, 'tu')
    .replace(/fu/g, 'hu')
    .replace(/ji/g, 'zi')
    .replace(/sh([auo])/g, 'sy$1')
    .replace(/ch([auo])/g, 'ty$1')
    .replace(/j([auo])/g, 'zy$1')
    .replace(/c([aou])/g, 'k$1');
}

/**
 * フォルダ・タグ名に対して、かな・カタカナ・ローマ字（入力途中含む）で部分一致判定を行う。
 */
export function matchesOrgQuery(targetName: string, rawQuery: string): boolean {
  const query = rawQuery.trim();
  if (!query) return true;

  const normTarget = toHiragana(targetName);
  const normQuery = toHiragana(query);
  if (normTarget.includes(normQuery)) {
    return true;
  }

  const normalizedQueryRomaji = normalizeRomaji(kanaToRomaji(normQuery, 'repeat'));
  if (!normalizedQueryRomaji) return false;

  const targetVariants = [
    normalizeRomaji(kanaToRomaji(normTarget, 'repeat')),
    normalizeRomaji(kanaToRomaji(normTarget, 'drop')),
    normalizeRomaji(kanaToRomaji(normTarget, 'hyphen')),
  ];

  return targetVariants.some((variant) => variant.includes(normalizedQueryRomaji));
}
