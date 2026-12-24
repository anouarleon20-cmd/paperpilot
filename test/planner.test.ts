import assert from "node:assert/strict";
import { test } from "node:test";
import { detectIntent, reminderDate, subjectOf } from "../server/agent/planner.ts";

test("detects what the user wants in English and Dutch", () => {
  const cases: [string, string][] = [
    ["Cancel my gym membership", "cancel"],
    ["Ik wil mijn energiecontract opzeggen", "cancel"],
    ["Zeg mijn sportschool op", "cancel"],
    ["Help me object to the tax assessment", "object"],
    ["Ik wil bezwaar maken tegen de aanslag", "object"],
    ["Did any of my subscriptions get more expensive?", "price"],
    ["How much do I spend on subscriptions?", "money"],
    ["Wat zijn mijn vaste lasten?", "money"],
    ["What's due this month?", "deadlines"],
    ["Wat moet ik deze week regelen?", "deadlines"],
    ["Remind me tomorrow to call the landlord", "remind"],
    ["What is my deductible?", "qa"],
  ];
  for (const [goal, intent] of cases) assert.equal(detectIntent(goal), intent, goal);
});

test("extracts the subject and reminder dates", () => {
  assert.equal(subjectOf("Please cancel my gym membership"), "gym membership");
  assert.equal(subjectOf("Ik wil mijn energiecontract opzeggen"), "energiecontract");
  assert.equal(reminderDate("remind me tomorrow", "2026-12-24"), "2026-12-25");
  assert.equal(reminderDate("remind me in 2 weeks", "2026-12-24"), "2027-01-07");
  assert.equal(reminderDate("herinner me op 3 januari 2027", "2026-12-24"), "2027-01-03");
  assert.equal(reminderDate("remind me about rent", "2026-12-24"), null);
});
