import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CONVERSATION_EVAL_CASES, summarizeConversationEval } from "../src/evaluation/conversation-eval";

describe("conversation evaluation cases", () => {
  it("scores follow-ups, missing evidence, injection, and calculations without a live model", () => {
    const summary = summarizeConversationEval();
    assert.equal(summary.live, false);
    assert.equal(summary.cases, CONVERSATION_EVAL_CASES.length);
    assert.deepEqual(summary.failed, []);
    const followUp = summary.scores.find((score) => score.id === "lodging-follow-up");
    assert.equal(followUp?.retrievesFreshEvidence, true);
    assert.equal(followUp?.assistantTextUsedAsQuery, false);
    const calculation = summary.scores.find((score) => score.id === "half-day-calculation");
    assert.equal(calculation?.supported, false);
    assert.equal(summary.scores.find((score) => score.id === "vague-follow-up")?.ambiguous, true);
  });
});