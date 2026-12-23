import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { classifyLine, isDirect, namesAssistant, type LineKind } from "../src/meetings/routing.js";

const TABLE: readonly [string, LineKind][] = [
  ["How many nodes does the cluster have?", "question"],
  ["Qual é o prazo do contrato?", "question"],
  ["So the second region is paid for, right?", "question"],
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
  ["Cloud.", "noise"],
  ["Sim, sim, sim.", "noise"],
  ["Thomas.", "noise"],
  ["", "noise"],
];

describe("routing", () => {
  it("sends questions, requests and calls to the assistant straight to an answer", () => {
    for (const [text, kind] of TABLE) assert.equal(classifyLine(text), kind, text);
    assert.deepEqual(["question", "request", "addressed", "statement", "noise"].map((kind) => isDirect(kind as LineKind)), [true, true, true, false, false]);
  });

  it("knows the name however speech recognition writes it, only when somebody is being called", () => {
    for (const text of ["Claudio,", "Cláudia, olha", "Ok Cloud, go on", "Ei, Clode", "Obrigado, Claud."]) assert.equal(namesAssistant(text), true, text);
    for (const text of ["Our cloud bill", "it lives in the cloud.", "eu pedi pro Claude gerar", "clouds, rain"]) assert.equal(namesAssistant(text), false, text);
  });
});
