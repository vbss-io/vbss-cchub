import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { classifyLine, isDirect, isTopiclessCall, namesAssistant, type LineKind } from "../src/meetings/routing.js";

const TABLE: readonly [string, LineKind][] = [
  ["How many nodes does the cluster have?", "question"],
  ["Qual é o prazo do contrato?", "question"],
  ["So the second region is paid for, right?", "statement"],
  ["And who pays for the second region, right?", "question"],
  ["Claudio, how much does it cost", "addressed"],
  ["Cláudio, quanto custa o plano", "addressed"],
  ["Claudia me fala o prazo do contrato", "addressed"],
  ["Claud quantos servidores temos", "addressed"],
  ["Cloud, quantos servidores temos", "addressed"],
  ["Clode, where is the runbook?", "addressed"],
  ["Então, Cláudio, o que falta no contrato", "addressed"],
  ["Tá bom, mas ô Claudio, mostra o desenho", "addressed"],
  ["Hey Cloud, where is the runbook", "addressed"],
  ["E o prazo do contrato, Claudio?", "addressed"],
  ["We are all set. Claude, sum up the plan.", "addressed"],
  ["Me explica a fila de pagamentos", "request"],
  ["Eu preciso que você responda o que a Marina perguntou", "request"],
  ["Então, você pode listar os ambientes", "request"],
  ["Explica o desenho da rede pra gente", "request"],
  ["Diz aí o nome do cluster", "request"],
  ["Can you list the environments", "request"],
  ["Tell me who owns the budget", "request"],
  ["I need you to summarize the decision", "request"],
  ["The cloud provider bills us monthly", "statement"],
  ["We moved it all to the cloud.", "statement"],
  ["Cloud run is what we picked last year", "statement"],
  ["O Claude gera os cards sozinho", "statement"],
  ["A plataforma roda na nossa rede, mas o Cloud.", "statement"],
  ["Fala galera, bom dia a todos", "statement"],
  ["We will deploy the service on Friday.", "statement"],
  ["Hmm.", "noise"],
  ["Tá, beleza.", "noise"],
  ["Né?", "noise"],
  ["Cloud.", "statement"],
  ["Sim, sim, sim.", "noise"],
  ["Thomas.", "noise"],
  ["", "noise"],
];

const CALLS = [
  "Claudio, responde.",
  "Claudio, responde isso.",
  "Claudio, explica.",
  "Claude, help.",
  "Cláudia, responde aí por favor",
  "Cloud, answer that.",
  "Ô Claud, pode responder essa pergunta?",
  "Clode, me ajuda",
];

const CHATTER = [
  "Tudo bem?",
  "Bom dia, tudo bom?",
  "Oi, tudo bem com vocês?",
  "Como é que você tá?",
  "How are you?",
  "Vocês estão me ouvindo?",
  "Está dando pra ver minha tela?",
  "Dá para ouvir?",
  "Can you hear me now?",
  "Do you see my screen?",
  "Beleza, pessoal?",
  "Fechou, gente?",
  "Alguma dúvida?",
  "Any questions?",
  "Entendeu?",
  "Deu pra entender?",
  "A gente faz isso amanhã, né?",
  "Vai ficar bom assim, né?",
  "Vai ficar bom assim né?",
  "Entendi, então é isso, certo?",
  "A fila é assíncrona, entendeu?",
  "Quando eu subo ele reinicia sozinho, sabe?",
  "It works like that, right?",
  "We ship on Monday, correct?",
  "Lista de presença ficou com o João.",
  "Resumo do dia: nada bloqueado.",
  "Busca ativa está em andamento.",
  "Lista de convidados já saiu.",
  "Check in is at nine.",
  "List of attendees is with John.",
  "Obrigado, Cláudio.",
  "Claudio.",
  "Claude?",
  "Claudio, e aí?",
  "O Claude gera os cards sozinho.",
  "O Cláudio vai abrir o chamado amanhã.",
];

const ASKED = [
  "Quando é o deploy, né?",
  "E qual o IP do servidor, certo?",
  "O deploy é quando, né?",
  "Você sabe quem é o dono, né?",
  "Claudio, é isso mesmo, né?",
  "O deploy não foi aprovado pelo cliente?",
  "Esse é o IP certo?",
  "Tudo bem? Quando é o deploy?",
  "Me explica isso, tá?",
  "Claudio, tudo bem?",
  "Who owns it, right?",
  "Lista os ambientes.",
  "Resume o que foi decidido",
  "Mostra o desenho da rede",
  "Compare the two options",
];

describe("routing", () => {
  it("answers a short call by name with any request verb, and knows when it has no topic", () => {
    for (const text of CALLS) assert.deepEqual([classifyLine(text), isTopiclessCall(text)], ["addressed", true], text);
    for (const text of ["Claudio, explica a fila", "Claude, help with the budget", "Claudio, quanto custa?", "Claudio.", "Responde isso.", "O Claude responde isso"]) assert.equal(isTopiclessCall(text), false, text);
  });

  it("leaves greetings, sound checks, tag questions and nouns that look like verbs to the gate", () => {
    for (const text of CHATTER) assert.equal(isDirect(classifyLine(text)), false, text);
    for (const text of ASKED) assert.equal(isDirect(classifyLine(text)), true, text);
  });

  it("sends questions, requests and calls to the assistant straight to an answer", () => {
    for (const [text, kind] of TABLE) assert.equal(classifyLine(text), kind, text);
    assert.deepEqual(["question", "request", "addressed", "statement", "noise"].map((kind) => isDirect(kind as LineKind)), [true, true, true, false, false]);
  });

  it("knows the name however speech recognition writes it, only when somebody is being called", () => {
    for (const text of ["Claudio,", "Cláudia, olha", "Ok Cloud, go on", "Ei, Clode", "Obrigado, Claud."]) assert.equal(namesAssistant(text), true, text);
    for (const text of ["Our cloud bill", "it lives in the cloud.", "eu pedi pro Claude gerar", "clouds, rain"]) assert.equal(namesAssistant(text), false, text);
  });
});
