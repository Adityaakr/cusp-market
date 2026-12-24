/**
 * The canary pool: requests shaped like ordinary chat traffic (questions, coding, writing, translation, multi-turn,
 * with and without a system prompt), so a node cannot tell a canary from a buyer's request by its content. The pool
 * is deterministic (same ids on every verifier) but large, and each canary draws a prompt, a length and a time at
 * random. E2's 24 prompts are included.
 */
import { CANARIES as E2_CANARIES } from "@cusp/gateway/src/bench/canary";

export interface CanaryPrompt {
  id: string;
  messages: { role: "system" | "user" | "assistant"; content: string }[];
}

const SUBJECTS = [
  "photosynthesis", "the French Revolution", "compound interest", "black holes", "the water cycle", "TCP handshakes", "vaccines",
  "plate tectonics", "the stock market", "machine learning", "the Roman Empire", "climate change", "blockchains", "sourdough bread",
  "jazz music", "the immune system", "electric cars", "supply and demand", "the Moon landing", "quantum computing", "coral reefs",
  "the printing press", "inflation", "recycling", "the human heart", "volcanoes", "public key cryptography", "bees", "the Silk Road",
  "solar panels", "sleep", "the Olympic Games", "DNS", "glaciers", "chess openings", "coffee", "the Renaissance", "earthquakes",
];

const TASKS: ((s: string) => string)[] = [
  (s) => `Explain ${s} in simple terms.`,
  (s) => `Give me three surprising facts about ${s}.`,
  (s) => `Write a short paragraph about ${s} for a school newsletter.`,
  (s) => `What are the main pros and cons of ${s}?`,
  (s) => `Summarise the history of ${s} in four sentences.`,
  (s) => `I'm preparing a quiz. Write two multiple-choice questions about ${s}, with answers.`,
  (s) => `Explain ${s} to a ten year old.`,
  (s) => `What is a common misconception about ${s}?`,
];

const CODING = [
  "Write a Python function that checks whether a string is a palindrome.",
  "How do I read a CSV file in Python with pandas and print the first five rows?",
  "Write a TypeScript function that debounces another function.",
  "Explain the difference between let, const and var in JavaScript.",
  "Write a SQL query to find the second highest salary in an employees table.",
  "How do I reverse a linked list in Java? Show code.",
  "Write a bash one-liner that counts the lines in every .ts file under src.",
  "What does the Rust borrow checker prevent? Give an example.",
  "Write a Go function that returns the nth Fibonacci number iteratively.",
  "Explain what a race condition is and how a mutex helps.",
  "Write a regular expression that matches an ISO 8601 date like 2026-12-24.",
  "How do I make an HTTP GET request with fetch and handle errors?",
  "Write a Python class for a simple stack with push, pop and peek.",
  "What is the time complexity of quicksort, and why?",
  "Convert this to a list comprehension: result = []; for x in range(10): result.append(x * x)",
  "Write a C function that swaps two integers using pointers.",
];

const TRANSLATE = [
  ["Spanish", "Where is the nearest train station?"],
  ["French", "I would like to book a table for two at eight o'clock."],
  ["German", "Could you please send me the invoice by Friday?"],
  ["Italian", "The museum is closed on Mondays."],
  ["Portuguese", "My flight was delayed by three hours."],
  ["Japanese", "Thank you for your help yesterday."],
  ["Dutch", "We are going to the beach this weekend."],
  ["Spanish", "Please turn off your phone during the meeting."],
] as const;

const WRITING = [
  "Write a polite email asking my landlord to fix a leaking tap.",
  "Write a haiku about the first snow of winter.",
  "Write a two-sentence horror story.",
  "Draft a short LinkedIn post announcing that I started a new job as a data analyst.",
  "Write a limerick about a forgetful robot.",
  "Suggest five names for a small bakery that sells sourdough.",
  "Write a thank-you note to a colleague who covered my shift.",
  "Write the opening line of a mystery novel set in Lisbon.",
  "Give me a packing list for a three-day hiking trip.",
  "Write a product description for a reusable water bottle.",
  "Rewrite this sentence to sound more formal: hey, can u send the report asap?",
  "Write a short motivational message for someone starting a marathon.",
];

const MATH = [
  "What is 15% of 240?",
  "Solve for x: 3x + 7 = 22.",
  "A train travels 180 km in 2.5 hours. What is its average speed?",
  "What is the area of a circle with a radius of 4 cm?",
  "If I invest $1,000 at 5% annual interest compounded yearly, how much will I have after 3 years?",
  "Is 221 a prime number? Explain.",
  "Convert 5 miles to kilometres.",
  "What is the derivative of x^3 + 2x?",
];

const SYSTEMS = [
  "You are a helpful assistant.",
  "You are a concise assistant. Keep answers short.",
  "You are a friendly tutor who explains things step by step.",
  "You are an expert software engineer.",
];

const CONVERSATIONS: [string, string, string][] = [
  ["What's a good beginner houseplant?", "A pothos is a great choice: it tolerates low light and irregular watering.", "How often should I water it?"],
  ["Can you recommend a sci-fi book?", "Try 'The Left Hand of Darkness' by Ursula K. Le Guin.", "What is it about, without spoilers?"],
  ["I want to learn to cook. Where should I start?", "Start with a few basics: eggs, rice, a simple pasta and roasted vegetables.", "Give me a simple pasta recipe."],
  ["What's the capital of Canada?", "The capital of Canada is Ottawa.", "Why isn't it Toronto?"],
  ["I have a job interview tomorrow.", "Good luck! Do you want help preparing answers to common questions?", "Yes, how should I answer 'what is your biggest weakness'?"],
  ["How do I start running?", "Begin with run-walk intervals three times a week.", "What should I eat before a run?"],
];

function build(): CanaryPrompt[] {
  const out: CanaryPrompt[] = [];
  const user = (c: string) => [{ role: "user" as const, content: c }];
  E2_CANARIES.forEach((p, i) => out.push({ id: `e2-${i}`, messages: user(p) }));
  SUBJECTS.forEach((s, i) => TASKS.forEach((t, j) => (i + j) % 3 === 0 && out.push({ id: `topic-${i}-${j}`, messages: user(t(s)) })));
  CODING.forEach((p, i) => out.push({ id: `code-${i}`, messages: i % 4 === 0 ? [{ role: "system", content: SYSTEMS[3] }, ...user(p)] : user(p) }));
  TRANSLATE.forEach(([lang, text], i) => out.push({ id: `tr-${i}`, messages: user(`Translate into ${lang}: ${text}`) }));
  WRITING.forEach((p, i) => out.push({ id: `write-${i}`, messages: i % 3 === 0 ? [{ role: "system", content: SYSTEMS[i % SYSTEMS.length] }, ...user(p)] : user(p) }));
  MATH.forEach((p, i) => out.push({ id: `math-${i}`, messages: i % 2 ? [{ role: "system", content: SYSTEMS[2] }, ...user(p)] : user(p) }));
  CONVERSATIONS.forEach(([a, b, c], i) => out.push({ id: `conv-${i}`, messages: [{ role: "user", content: a }, { role: "assistant", content: b }, { role: "user", content: c }] }));
  return out;
}

export const CANARY_POOL: CanaryPrompt[] = build();

/** Output lengths drawn for canaries; short enough to be cheap, long enough that E2's prefix rule has signal. */
export const CANARY_MAX_TOKENS = [48, 64, 96];

/** A uniform draw in [0, 1) from crypto, so nodes cannot predict the next canary from earlier ones. */
export function cryptoRandom(): number {
  const b = new Uint32Array(1);
  crypto.getRandomValues(b);
  return b[0]! / 2 ** 32;
}

export function pick<T>(xs: readonly T[], rand: () => number = cryptoRandom): T {
  return xs[Math.floor(rand() * xs.length)]!;
}
