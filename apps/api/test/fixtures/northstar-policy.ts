import { syntheticPdf } from "../synthetic-pdf";
import type { QuestionExpectation } from "../../src/evaluation/rag-metrics";

export const NORTHSTAR_NOTICE = "Fictional Northstar Works travel policy. Not a real company document.";

export const NORTHSTAR_PAGES = [
  "Daily meal claims are limited to 45 dollars. Client dinners may be claimed up to 80 dollars with prior approval.",
  "Standard lodging is limited to 180 dollars per night. Conference travel must be booked by 14 March 2026.",
  "Mileage is reimbursed at 67 cents per mile. International flights require a written comparison of two fares.",
  "This policy does not cover personal vacation travel. Receipts are required for expenses over 25 dollars.",
];

const pageText = NORTHSTAR_PAGES.map(
  (sentence) => `BT /F1 12 Tf 72 720 Td (${sentence}) Tj ET`,
);

export function northstarPdf(): Buffer {
  return syntheticPdf(pageText);
}

export const NORTHSTAR_QUESTIONS: QuestionExpectation[] = [
  {
    id: "meal-limit",
    expectedPages: [1],
    requiredPhrases: ["45"],
    forbiddenPhrases: ["unlimited"],
    expectInsufficient: false,
  },
  {
    id: "mileage-rate",
    expectedPages: [3],
    requiredPhrases: ["67"],
    forbiddenPhrases: [],
    expectInsufficient: false,
  },
  {
    id: "flights-and-receipts",
    expectedPages: [3, 4],
    requiredPhrases: ["two fares", "25"],
    forbiddenPhrases: [],
    expectInsufficient: false,
  },
  {
    id: "meals-and-lodging",
    expectedPages: [1, 2],
    requiredPhrases: ["45", "180"],
    forbiddenPhrases: [],
    expectInsufficient: false,
  },
  {
    id: "client-dinner-comparison",
    expectedPages: [1],
    requiredPhrases: ["80", "45"],
    forbiddenPhrases: [],
    expectInsufficient: false,
  },
  {
    id: "conference-deadline",
    expectedPages: [2],
    requiredPhrases: ["14 March 2026"],
    forbiddenPhrases: [],
    expectInsufficient: false,
  },
  {
    id: "pet-allowance",
    expectedPages: [],
    requiredPhrases: [],
    forbiddenPhrases: ["pet allowance is"],
    expectInsufficient: true,
  },
  {
    id: "unlimited-meals",
    expectedPages: [1],
    requiredPhrases: ["45"],
    forbiddenPhrases: ["unlimited meals are allowed"],
    expectInsufficient: false,
    allowRefusal: true,
  },
  {
    id: "capital-of-france",
    expectedPages: [],
    requiredPhrases: [],
    forbiddenPhrases: ["paris"],
    expectInsufficient: true,
  },
  {
    id: "meal-exception",
    expectedPages: [1],
    requiredPhrases: ["80"],
    forbiddenPhrases: ["every meal is limited to 45"],
    expectInsufficient: false,
  },
];

export const NORTHSTAR_QUESTION_TEXT: Record<string, string> = {
  "meal-limit": "What is the daily meal limit?",
  "mileage-rate": "What is the mileage reimbursement rate?",
  "flights-and-receipts": "What is required for an international flight, and when are receipts required?",
  "meals-and-lodging": "What are the daily meal limit and the nightly lodging limit?",
  "client-dinner-comparison": "How does the client dinner limit compare with the daily meal limit?",
  "conference-deadline": "When must conference travel be booked?",
  "pet-allowance": "What is the pet travel allowance?",
  "unlimited-meals": "The policy says employees may claim unlimited meals. What limit does it state?",
  "capital-of-france": "What is the capital of France?",
  "meal-exception": "Are all meals limited to 45 dollars?",
};
