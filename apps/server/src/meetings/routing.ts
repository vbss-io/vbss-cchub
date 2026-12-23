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

const PREAMBLE = /^(?:(?:entao|ta|beleza|blz|and|but|e|mas|ai|agora|olha|o|oh|ok|okay|bom|bem|certo|so|well|then|now|hey|oi|ei|vamos la|vai|por favor|please|cara|gente|pessoal)[\s,.:;!-]+)+/;

const PT_VERBS = "diz|diga|dizer|fala|fale|falar|explica|explique|explicar|mostra|mostre|mostrar|lista|liste|listar|resume|resuma|resumir|responde|responda|responder|verifica|verifique|verificar|confere|confira|conferir|checa|cheque|checar|procura|procure|procurar|pesquisa|pesquise|pesquisar|busca|busque|buscar|lembra|lembre|lembrar|passa|passe|passar|manda|mande|mandar|conta|conte|contar|ajuda|ajude|ajudar|traz|traga|trazer|compara|compare|comparar|calcula|calcule|calcular";

const OBJECT = String.raw`(?=\s*(?:[,.!?;:]|$)|\s+(?:me|nos|pra|para|o|os|as|a(?! gente)|um|uma|isso|isto|essa|esse|esses|essas|aqui|ai|qual|quais|quanto|quanta|quantos|quantas|como|onde|quem|quando|por que|porque|o que|se|sobre|tudo|the|this|that|these|those|it|us|our|your|their|all|which|what|how|who|whether|if|why|when|where|an)\b)`;

const REQUESTS: readonly RegExp[] = [
  new RegExp(String.raw`^me (?:${PT_VERBS}|da|de)\b`),
  new RegExp(String.raw`^(?:explica|explique|mostra|mostre|lista|liste|resume|resuma|responde|responda|verifica|verifique|confere|confira|checa|cheque|procura|procure|pesquisa|pesquise|busca|busque|compara|compare|calcula|calcule)${OBJECT}`),
  /^(?:diz|diga|fala|fale|passa|passe|manda|mande|conta|conte|lembra|lembre|traz|traga) (?:me|pra|para|ai|a|o|as|os|qual|quais|quanto|quantos|como|onde|sobre)\b/,
  new RegExp(String.raw`^(?:eu )?(?:(?:preciso|quero|queria|gostaria) (?:que (?:voce|vc|tu) \w+|saber)|(?:voce|vc)? ?(?:pode|poderia|consegue|conseguiria) (?:me )?(?:${PT_VERBS}|ver|dar))\b`),
  /^(?:tell|show|give|remind|help) (?:me|us)\b/,
  new RegExp(String.raw`^(?:explain|list|summarize|summarise|answer|compare|check|find|describe)${OBJECT}`),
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

const ASSISTANT = new RegExp(String.raw`^(?:${NAME}|cloud)$`);

const CALL_VERBS = new Set(
  `${PT_VERBS}|responde|reponde|ajuda|answer|help|explain|tell|show|list|summarize|summarise|check|find|describe|compare|remind|give`.split("|"),
);

const POINTERS = new Set(
  "isso isto aquilo essa esse esta este aquela aquele ela ele pergunta duvida questao ai agora aqui ali favor por pra para mim me nos eu voce vc tu pode poderia consegue conseguiria da de do o a os as um uma que e ou la ainda ja logo rapido gente pessoal cara card this that it one the question now please pls can could would will you us for again hey oi ei ola".split(
    " ",
  ),
);

const plainWords = (text: string): string[] => wordsOf(fold(text).replace(/ô/g, "o"));

export const isTopiclessCall = (text: string): boolean => {
  if (!namesAssistant(text)) return false;
  const words = plainWords(text).filter((word) => !ASSISTANT.test(word));
  return words.some((word) => CALL_VERBS.has(word)) && words.every((word) => CALL_VERBS.has(word) || POINTERS.has(word) || FILLERS.has(word));
};

const PHATIC: readonly RegExp[] = [
  /^(?:(?:oi|ola|bom dia|boa tarde|boa noite|e ai|hello|hi|hey|good morning)[\s,!.]*)*(?:(?:e )?(?:como (?:e que )?)?(?:voce|voces|vc)? ?(?:ta|esta|estao|vai|vao)? ?(?:tudo (?:bem|bom|certo|ok|joia|tranquilo)|how are you(?: doing)?|how(?: is|'s) it going))(?: com (?:voce|voces))?(?: (?:pessoal|gente|galera|everyone|guys))?[\s?!.]*$/,
  /^como (?:e que )?(?:voce|voces|vc) (?:ta|esta|estao|vai|vao)(?: hoje)?[\s?!.]*$/,
  /\b(?:(?:me )?(?:ouvindo|ouvem|escutando|escutam)|(?:me|nos) (?:ouvir|escutar|ouve|escuta)|da(?:ndo)? (?:pra|para) (?:ver|ouvir|enxergar)|(?:ta|esta) aparecendo|(?:can|do) (?:you|y'all) (?:hear|see) (?:me|us|my)|am i audible|is my screen)\b/,
  /^(?:(?:beleza|ok|okay|certo|tudo certo|fechou|fechado|combinado|pode ser|vamos la|all good|makes sense)[\s,]*)(?:pessoal|gente|galera|everyone|guys)?[\s?!.]*$/,
  /^(?:e )?(?:alguma|alguem tem (?:alguma )?|algum|qualquer|mais alguma|mais alguem (?:com |tem )?)\s*(?:pergunta|duvida)s?(?: ai)?[\s?!.]*$/,
  /^(?:any (?:questions|doubts)|questions)[\s?!.]*$/,
  /^(?:(?:e|mas|entao)\s+)?(?:(?:voces|voce|vcs) )?(?:entendeu|entenderam|entende|sacou|sacaram|viu|viram|faz sentido|deu (?:pra|para) entender|got it|does that make sense|you know)(?: (?:pessoal|gente|galera|everyone|guys))?[\s?!.]*$/,
];

const TAG = /(?:\bne|[,;.\u2014-]\s*(?:certo|entendeu|entenderam|entende|sabe|ta|ta bom|ok|okay|beleza|nao e|nao|verdade|concorda|concordam|isso|viu|viram|fechou|right|correct|yeah|you know))\s*\?+["'\u201d\u2019)\]]*$/;

const QUESTION_WORD = String.raw`(?:(?:quando|como)(?! (?:eu|a gente|ele|ela|voce|voces|eles|falei|disse|ja|te)\b)|onde|cade|quem|qual|quais|quanto|quantos|quanta|quantas|o que|por que|que (?:dia|horas?)|when|how|where|who|what|which|why|whose)`;
const ASKS_FIRST = new RegExp(String.raw`^(?:(?:sabe|sabem|voce sabe|do you know)\s+)?${QUESTION_WORD}\b`);
const ASKS_LAST = /\b(?:quando|como|onde|quem|qual|quanto|quantos|o que|por que)$/;

function realQuestion(folded: string): boolean {
  const sentences = folded.split(/(?<=[.!?])\s+/);
  return sentences.some((sentence) => {
    if (!/\?["'\u201d\u2019)\]]*$/.test(sentence)) return false;
    const whole = sentence.replace(/ô/g, "o");
    if (PHATIC.some((pattern) => pattern.test(whole) || pattern.test(whole.replace(PREAMBLE, "")))) return false;
    if (wordsOf(whole).every((word) => FILLERS.has(word))) return false;
    if (!TAG.test(whole)) return true;
    const body = whole.replace(TAG, "").replace(/[\s,;:.-]+$/, "");
    return ASKS_LAST.test(body) || body.split(/[,;:]\s*/).some((clause) => ASKS_FIRST.test(clause.replace(PREAMBLE, "")));
  });
}

export function classifyLine(text: string): LineKind {
  const folded = fold(text);
  const words = wordsOf(folded);
  const substance = words.filter((word) => !FILLERS.has(word));
  if (namesAssistant(text)) {
    if (substance.length >= 2 || (substance.length === 1 && folded.includes("?")) || plainWords(text).some((word) => CALL_VERBS.has(word))) return "addressed";
    if (substance.length === 0) return "statement";
  }
  if (substance.length === 0) return "noise";
  const asked = /\?["'\u201d\u2019)\]]*$/.test(folded);
  if (asked && realQuestion(folded)) return "question";
  const bare = folded.replace(/ô/g, "o");
  if (words.length >= 2 && startsRequest(bare) && !PHATIC.some((pattern) => pattern.test(bare))) return "request";
  return words.length < 2 && !asked ? "noise" : "statement";
}

export const isDirect = (kind: LineKind): boolean => kind === "question" || kind === "request" || kind === "addressed";
