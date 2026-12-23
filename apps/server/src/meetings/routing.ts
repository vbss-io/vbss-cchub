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

const IMPERATIVES =
  "explica|explique|mostra|mostre|lista|liste|resume|resuma|responde|responda|verifica|verifique|confere|confira|checa|cheque|procura|procure|pesquisa|pesquise|busca|busque|compara|compare|calcula|calcule|explain|list|summarize|summarise|answer|check|find|describe|tell|show|give|remind|help|verify|calculate";

const REQUESTS: readonly RegExp[] = [
  new RegExp(String.raw`^me (?:${PT_VERBS}|da|de)\b`),
  new RegExp(String.raw`^(?:${IMPERATIVES})(?=\s+\S|,\s*(?:por favor|please|pra mim|para mim)\b)`),
  /^(?:diz|diga|fala|fale|manda|mande|conta|conte|lembra|lembre|traz|traga) (?:me|pra|para|ai|a|o|as|os|qual|quais|quanto|quantos|como|onde|sobre)\b/,
  /^(?:passa|passe) (?:me|pra|para|ai)\b/,
  new RegExp(String.raw`^(?:eu )?(?:(?:preciso|quero|queria|gostaria) (?:que (?:voce|vc|tu) \w+|saber)|(?:voce|vc)? ?(?:pode|poderia|consegue|conseguiria) (?:me )?(?:${PT_VERBS}|ver|dar))\b`),
  /^(?:can|could|would|will) you\b/,
  /^i (?:need|want) (?:you to|to know)\b/,
];

const OPENER =
  "o|a|os|as|um|uma|isso|isto|essa|esse|essas|esses|esta|este|aquele|aquela|se|que|porque|por|pra|para|me|nos|ai|aqui|como|onde|quem|qual|quais|quando|quanto|quantos|tudo|the|an|this|that|these|those|it|us|our|your|their|my|if|whether|what|how|why|who|where|when|which|all";

const NARRATION: readonly RegExp[] = [
  /^\w+ (?:do|da|dos|das|of)\b/,
  /^\w+ de (?!novo\b|volta\b|uma\b|forma\b)/,
  new RegExp(String.raw`^\w+ (?!(?:${OPENER})\b)[\w-]+ (?:esta|ta|foi|ficou|saiu|is|are|was|were|went|has|will)\b`),
  /^\w+ bem\b(?! (?:rapido|rapidinho|curto|resumido|devagar|simples|direitinho))/,
  /,\s*\w+(?:ou|iu|eu)[.!\s]*$/,
  /\b(?:later|mais tarde)[.!\s]*$/,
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
    return REQUESTS.some((pattern) => pattern.test(body)) && !NARRATION.some((pattern) => pattern.test(body));
  });

const ASSISTANT = new RegExp(String.raw`^(?:${NAME}|cloud)$`);

const CALL_VERBS = new Set(
  `${PT_VERBS}|responde|reponde|ajuda|answer|help|explain|tell|show|list|summarize|summarise|check|find|describe|compare|remind|give`.split("|"),
);

const POINTERS = new Set(
  "isso isto aquilo essa esse esta este aquela aquele ela ele dele dela deles delas ultima ultimo melhor novo mais out pergunta duvida questao ai agora aqui ali favor por pra para mim me nos eu voce vc tu pode poderia consegue conseguiria da de do o a os as um uma que e ou la ainda ja logo rapido gente pessoal cara card this that it one the question now please pls can could would will you us for again hey oi ei ola".split(
    " ",
  ),
);

const ASKS = new Set([...CALL_VERBS, "acha", "achas", "think"]);

const plainWords = (text: string): string[] => wordsOf(fold(text).replace(/ô/g, "o"));

export const isTopiclessCall = (text: string): boolean => {
  if (!namesAssistant(text)) return false;
  const words = plainWords(text).filter((word) => !ASSISTANT.test(word));
  return words.some((word) => ASKS.has(word)) && words.every((word) => ASKS.has(word) || POINTERS.has(word) || FILLERS.has(word));
};

const GREETING = /^(?:oi|ola|ei|e ai|hey|hi|hello|fala|bom dia|boa tarde|boa noite|good morning|good afternoon)(?: a tod[oa]s| \p{L}+)?\s*[,!.]+\s*/u;
const OPENING = /^(?:(?:bom dia|boa tarde|boa noite|good morning|good afternoon|entao|ta|ok|okay|e|ai|mas|so|well|and|bom|oi|ola|ei|hey|hi|hello|cara|pessoal|gente|galera|everyone|guys)(?: |$))+/;
const CLOSING = /(?: (?:pessoal|gente|galera|everyone|guys|ai|agora|now))+$/;

const PHATIC: readonly RegExp[] = [
  /^(?:tudo (?:bem|bom|certo|ok|joia|tranquilo)(?: com (?:voces?|vcs?))?(?: por ai)?|como (?:vai|vao)(?: voces?| vcs?)?|como (?:e que )?(?:voces?|vcs?) (?:ta|esta|estao|vai|vao)(?: hoje)?|how are you(?: doing)?(?: today)?|how(?:['\u2019]?s| is) it going)$/,
  /^(?:(?:voces?|vcs?) )?(?:(?:ta|esta|estao|conseguem?) )?(?:me |nos )?(?:ouvindo|ouvem|ouve|ouvir|escutando|escutam|escuta|escutar)(?: bem| direito)?$/,
  /^(?:(?:voces?|vcs?) )?(?:(?:ta|esta|estao|conseguem?) )?(?:vendo|ver|veem|ve|enxergando|enxergam) (?:a )?minha tela$/,
  /^(?:(?:ta|esta) )?da(?:ndo)? (?:pra|para) (?:me )?(?:ver|ouvir|enxergar)(?: (?:a )?(?:minha )?tela)?(?: bem)?$/,
  /^(?:(?:a )?(?:minha )?tela )?(?:(?:ta|esta) )?aparecendo(?: (?:a )?(?:minha )?tela)?$/,
  /^meu audio (?:ta|esta) (?:bom|ok|saindo)$/,
  /^(?:(?:can|do) (?:you|y'all) (?:hear|see) (?:me|us|my screen)(?: ok| okay| well| clearly)?|am i audible|is my screen (?:visible|showing|up))$/,
  /^(?:beleza|certo|tudo certo|fechou|fechado|combinado|pode ser|vamos la|all good|makes sense|isn['\u2019]?t it|is it not|nao e|sabe|sabem|(?:podemos|vamos) comecar|shall we (?:start|begin))$/,
  /^(?:(?:(?:alguma|algum|mais alguma|qualquer|alguem tem(?: alguma| mais alguma)?|mais alguem(?: com| tem)?) )?(?:pergunta|duvida)s?|any (?:other |more )?(?:questions|doubts)|questions)$/,
  /^(?:(?:voces?|vcs?) )?(?:entendeu|entenderam|entende|sacou|sacaram|viu|viram|faz sentido|deu (?:pra|para) entender|got it|does that make sense|you know)$/,
];

const phatic = (folded: string): boolean =>
  folded.split(/(?<=[.!?])\s+/).every((sentence) => {
    const words = sentence
      .replace(GREETING, "")
      .replace(/[^\p{L}\p{N}'\u2019]+/gu, " ")
      .trim()
      .replace(OPENING, "")
      .replace(CLOSING, "");
    return words === "" || PHATIC.some((pattern) => pattern.test(words));
  });

const TAG = /(?:\bne|[,;.\u2014-]\s*(?:certo|entendeu|entenderam|entende|sabe|ta|ta bom|ok|okay|beleza|pode ser|nao e|nao|verdade|concorda|concordam|isso|viu|viram|fechou|right|correct|yeah|you know))\s*\?+["'\u201d\u2019)\]]*$/;

const QUESTION_WORD = /\b(?:quando|como|onde|cade|quem|qual|quais|quanto|quantos|quanta|quantas|o que|por que|pra que|para que|que (?:dia|horas?)|when|how|where|who|what|which|why|whose)\b/;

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
  const bare = folded.replace(/ô/g, "o");
  if (!phatic(bare)) {
    if (asked && !(TAG.test(bare) && !QUESTION_WORD.test(bare))) return "question";
    if (words.length >= 2 && startsRequest(bare)) return "request";
  }
  return words.length < 2 && !asked ? "noise" : "statement";
}

export const isDirect = (kind: LineKind): boolean => kind === "question" || kind === "request" || kind === "addressed";
