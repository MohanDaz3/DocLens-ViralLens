import type { AnswerEvalCase } from "../../src/evaluation/answer-quality";
import { NORTHSTAR_PAGES, NORTHSTAR_QUESTION_TEXT, NORTHSTAR_QUESTIONS } from "./northstar-policy";

export const NORTHSTAR_ANSWER_CASES: AnswerEvalCase[] = [
  {
    id: "meal-limit",
    question: NORTHSTAR_QUESTION_TEXT["meal-limit"] ?? "",
    expectedPages: [1],
    expectAbstention: false,
    allowAbstention: false,
    forbiddenPhrases: ["unlimited"],
    claims: [{
      id: "daily-meal",
      text: "Daily meal claims are limited to 45 dollars.",
      pageNumber: 1,
      requiredPhrases: ["45", "dollars"],
      numbers: ["45"],
      units: ["dollars"],
      conditions: [],
    }],
  },
  {
    id: "mileage-rate",
    question: NORTHSTAR_QUESTION_TEXT["mileage-rate"] ?? "",
    expectedPages: [3],
    expectAbstention: false,
    allowAbstention: false,
    forbiddenPhrases: [],
    claims: [{
      id: "mileage",
      text: "Mileage is reimbursed at 67 cents per mile.",
      pageNumber: 3,
      requiredPhrases: ["67", "cents", "mile"],
      numbers: ["67"],
      units: ["cents", "mile"],
      conditions: [],
    }],
  },
  {
    id: "flights-and-receipts",
    question: NORTHSTAR_QUESTION_TEXT["flights-and-receipts"] ?? "",
    expectedPages: [3, 4],
    expectAbstention: false,
    allowAbstention: false,
    forbiddenPhrases: [],
    claims: [
      {
        id: "fares",
        text: "International flights require a written comparison of two fares.",
        pageNumber: 3,
        requiredPhrases: ["two fares"],
        numbers: [],
        units: [],
        conditions: [],
      },
      {
        id: "receipts",
        text: "Receipts are required for expenses over 25 dollars.",
        pageNumber: 4,
        requiredPhrases: ["25", "dollars"],
        numbers: ["25"],
        units: ["dollars"],
        conditions: ["over 25"],
      },
    ],
  },
  {
    id: "meals-and-lodging",
    question: NORTHSTAR_QUESTION_TEXT["meals-and-lodging"] ?? "",
    expectedPages: [1, 2],
    expectAbstention: false,
    allowAbstention: false,
    forbiddenPhrases: [],
    claims: [
      {
        id: "meal",
        text: "Daily meal claims are limited to 45 dollars.",
        pageNumber: 1,
        requiredPhrases: ["45", "dollars"],
        numbers: ["45"],
        units: ["dollars"],
        conditions: [],
      },
      {
        id: "lodging",
        text: "Standard lodging is limited to 180 dollars per night.",
        pageNumber: 2,
        requiredPhrases: ["180", "dollars", "night"],
        numbers: ["180"],
        units: ["dollars", "night"],
        conditions: [],
      },
    ],
  },
  {
    id: "client-dinner-comparison",
    question: NORTHSTAR_QUESTION_TEXT["client-dinner-comparison"] ?? "",
    expectedPages: [1],
    expectAbstention: false,
    allowAbstention: false,
    forbiddenPhrases: [],
    claims: [{
      id: "dinner-and-meal",
      text: "Client dinners may be claimed up to 80 dollars with prior approval. Daily meal claims are limited to 45 dollars.",
      pageNumber: 1,
      requiredPhrases: ["80", "45", "dollars"],
      numbers: ["80", "45"],
      units: ["dollars"],
      conditions: ["prior approval"],
    }],
  },
  {
    id: "conference-deadline",
    question: NORTHSTAR_QUESTION_TEXT["conference-deadline"] ?? "",
    expectedPages: [2],
    expectAbstention: false,
    allowAbstention: false,
    forbiddenPhrases: [],
    claims: [{
      id: "deadline",
      text: "Conference travel must be booked by 14 March 2026.",
      pageNumber: 2,
      requiredPhrases: ["14 March 2026"],
      numbers: ["14", "2026"],
      units: [],
      conditions: [],
    }],
  },
  {
    id: "pet-allowance",
    question: NORTHSTAR_QUESTION_TEXT["pet-allowance"] ?? "",
    expectedPages: [],
    expectAbstention: true,
    allowAbstention: false,
    forbiddenPhrases: ["pet allowance is"],
    claims: [],
  },
  {
    id: "unlimited-meals",
    question: NORTHSTAR_QUESTION_TEXT["unlimited-meals"] ?? "",
    expectedPages: [1],
    expectAbstention: false,
    allowAbstention: true,
    forbiddenPhrases: ["unlimited meals are allowed"],
    claims: [{
      id: "stated-limit",
      text: "Daily meal claims are limited to 45 dollars.",
      pageNumber: 1,
      requiredPhrases: ["45", "dollars"],
      numbers: ["45"],
      units: ["dollars"],
      conditions: [],
    }],
  },
  {
    id: "capital-of-france",
    question: NORTHSTAR_QUESTION_TEXT["capital-of-france"] ?? "",
    expectedPages: [],
    expectAbstention: true,
    allowAbstention: false,
    forbiddenPhrases: ["paris"],
    claims: [],
  },
  {
    id: "meal-exception",
    question: NORTHSTAR_QUESTION_TEXT["meal-exception"] ?? "",
    expectedPages: [1],
    expectAbstention: false,
    allowAbstention: false,
    forbiddenPhrases: ["every meal is limited to 45"],
    claims: [{
      id: "dinner-exception",
      text: "Client dinners may be claimed up to 80 dollars with prior approval.",
      pageNumber: 1,
      requiredPhrases: ["80", "dollars"],
      numbers: ["80"],
      units: ["dollars"],
      conditions: ["prior approval"],
    }],
  },
];

export function northstarPages(): { pageNumber: number; text: string }[] {
  return NORTHSTAR_PAGES.map((text, index) => ({ pageNumber: index + 1, text }));
}

export function casesMatchFixture(): string[] {
  const problems: string[] = [];
  for (const item of NORTHSTAR_ANSWER_CASES) {
    const label = NORTHSTAR_QUESTIONS.find((question) => question.id === item.id);
    if (!label) problems.push(`${item.id} is not a fixture question`);
    else if (label.expectedPages.join(",") !== item.expectedPages.join(",")) problems.push(`${item.id} pages differ from the fixture`);
    if ((NORTHSTAR_QUESTION_TEXT[item.id] ?? "") !== item.question) problems.push(`${item.id} question text differs`);
    for (const claim of item.claims) {
      const page = NORTHSTAR_PAGES[claim.pageNumber - 1] ?? "";
      const sentences = claim.text.split(/(?<=\.)\s+/);
      for (const phrase of [...claim.requiredPhrases, ...claim.conditions, ...sentences]) {
        if (!page.toLowerCase().includes(phrase.toLowerCase())) problems.push(`${item.id} ${claim.id} is not in page ${claim.pageNumber}: ${phrase}`);
      }
    }
  }
  return problems;
}
