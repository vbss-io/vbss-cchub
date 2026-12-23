export type LineKind = "question" | "request" | "addressed" | "statement" | "noise";

const NAME = String.raw`(?:claud(?:io|ia|e|i)?|clode|klaud(?:io|e)?)`;
const HAIL = String.raw`(?:oi|ei|hey|ok|okay|ola)`;
const LEAD = String.raw`(?:(?:entao|ta|beleza|e|mas|ai)[\s,]+)*`;
const AFTER = String.raw`(?=\s*(?:[,.!?;:]|$))`;

const VOCATIVES: readonly RegExp[] = [
  new RegExp(String.raw`^\W*${LEAD}(?:${HAIL}[\s,]+|ô\s+)?${NAME}\b`),
  new RegExp(String.raw`^\W*${LEAD}o\s+${NAME}${AFTER}`),
  new RegExp(String.raw`(?:^|[\s,.!?;:])ô\s+${NAME}\b`),
  new RegExp(String.raw`[,.!?;:]\s*(?:(?:ô|oh|o|${HAIL})\s+)?${NAME}\b(?=\s*(?:[,.!?;:]|$))`),
  new RegExp(String.raw`[,.!?;:]\s*(?:(?:ô|${HAIL})\s+)${NAME}\b`),
  new RegExp(String.raw`(?:^|[,.!?;:]|\bô\s|\b${HAIL}\s)\s*(?:ô\s+|${HAIL}[\s,]+)?cloud${AFTER}`),
  new RegExp(String.raw`\b(?:ô|${HAIL})\s+cloud\b`),
];

const FILLERS = new Set(
  "a ah ai alo beleza blz bom cara certo claro e eh entao er hm hmm humm isso mas mm mhm ne nao o oh oi ok okay pois pronto right sei sim so ta tipo uh uhum um uai ue viu yeah yes yep no well then the and cloud claud claude claudio claudia claudi clode klaud klaudio klaude".split(
    " ",
  ),
);

const PREAMBLE = /^(?:(?:entao|ta|beleza|blz|e|mas|ai|agora|olha|o|oh|ok|okay|bom|bem|certo|so|well|then|now|hey|oi|ei|vamos la|vai|por favor|please|cara|gente|pessoal)[\s,.:;!-]+)+/;

const PT_VERBS = "diz|diga|dizer|fala|fale|falar|explica|explique|explicar|mostra|mostre|mostrar|lista|liste|listar|resume|resuma|resumir|responde|responda|responder|verifica|verifique|verificar|confere|confira|conferir|checa|cheque|checar|procura|procure|procurar|pesquisa|pesquise|pesquisar|busca|busque|buscar|lembra|lembre|lembrar|passa|passe|passar|manda|mande|mandar|conta|conte|contar|ajuda|ajude|ajudar|traz|traga|trazer|compara|compare|comparar|calcula|calcule|calcular";

const REQUESTS: readonly RegExp[] = [
  new RegExp(String.raw`^me (?:${PT_VERBS}|da|de)\b`),
  /^(?:explica|explique|mostra|mostre|lista|liste|resume|resuma|responde|responda|verifica|verifique|confere|confira|checa|cheque|procura|procure|pesquisa|pesquise|busca|busque|compara|compare|calcula|calcule)\b/,
  /^(?:diz|diga|fala|fale|passa|passe|manda|mande|conta|conte|lembra|lembre|traz|traga) (?:me|pra|para|ai|a|o|as|os|qual|quais|quanto|quantos|como|onde|sobre)\b/,
  new RegExp(String.raw`^(?:eu )?(?:(?:preciso|quero|queria|gostaria) (?:que (?:voce|vc|tu) \w+|saber)|(?:voce|vc)? ?(?:pode|poderia|consegue|conseguiria) (?:me )?(?:${PT_VERBS}|ver|dar))\b`),
  /^(?:tell|show|give|remind|help) (?:me|us)\b/,
  /^(?:explain|list|summarize|summarise|answer|compare|check|find|describe)\b/,
  /^(?:can|could|would|will) you\b/,
  /^i (?:need|want) (?:you to|to know)\b/,
];

const fold = (text: string): string =>
  text
    .toLowerCase()
    .replace(/ô/g, "\u0001")
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .replace(/\u0001/g, "ô")
    .replace(/\s+/g, " ")
    .trim();

const wordsOf = (folded: string): string[] => folded.split(/[^\p{L}\p{N}]+/u).filter((word) => word !== "");

export const namesAssistant = (text: string): boolean => {
  const folded = fold(text);
  return VOCATIVES.some((pattern) => pattern.test(folded));
};

const startsRequest = (folded: string): boolean =>
  folded.split(/(?<=[.!?;])\s+/).some((sentence) => {
    const body = sentence.replace(PREAMBLE, "");
    return REQUESTS.some((pattern) => pattern.test(body));
  });

export function classifyLine(text: string): LineKind {
  const folded = fold(text);
  const words = wordsOf(folded);
  const substance = words.filter((word) => !FILLERS.has(word));
  if (substance.length === 0) return "noise";
  if (substance.length >= 2 && namesAssistant(text)) return "addressed";
  if (/\?["'\u201d\u2019)\]]*$/.test(folded)) return "question";
  if (words.length >= 2 && startsRequest(folded.replace(/ô/g, "o"))) return "request";
  return words.length < 2 ? "noise" : "statement";
}

export const isDirect = (kind: LineKind): boolean => kind === "question" || kind === "request" || kind === "addressed";
