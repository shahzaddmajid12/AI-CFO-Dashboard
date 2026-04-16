/**
 * Gemini orchestration layer.
 *
 * Initialises the model with all tool declarations, then runs a multi-turn
 * agentic loop: ask -> tool call(s) -> feed results back -> final answer.
 */

import "dotenv/config";
import {
  GoogleGenerativeAI,
  HarmBlockThreshold,
  HarmCategory,
  type Part,
  type FunctionResponsePart,
} from "@google/generative-ai";
import { toolDeclarations, dispatchTool } from "./tools";

const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) throw new Error("Missing GEMINI_API_KEY in environment");

const genAI = new GoogleGenerativeAI(apiKey);

const model = genAI.getGenerativeModel({
  model: "gemini-2.5-flash",
  tools: [{ functionDeclarations: toolDeclarations }],
  safetySettings: [
    {
      category: HarmCategory.HARM_CATEGORY_HARASSMENT,
      threshold: HarmBlockThreshold.BLOCK_NONE,
    },
  ],
  systemInstruction: `You are a CFO-level financial analyst AI for Robotic Imaging, a company that
sends technicians to retail locations to perform site surveys. You have access to tools that
query the company's operational database.

When answering questions:
1. Always call the appropriate tool(s) to get real data before answering.
2. For profitability questions, use get_project_margins. For trends, use get_revenue_trend.
3. For fraud/audit questions, always call audit_technician_expenses.
4. Present numbers in a clear, executive-friendly format with $ signs and percentages.
5. Highlight key insights and any concerns that warrant attention.
6. Be concise but thorough — a CFO needs the signal, not noise.`,
});

// ---------------------------------------------------------------------------
// Main ask function: handles multi-step tool-call loop
// ---------------------------------------------------------------------------

export async function ask(question: string): Promise<string> {
  const chat = model.startChat({ history: [] });

  let response = await chat.sendMessage(question);
  let candidate = response.response.candidates?.[0];

  const MAX_ROUNDS = 5;
  let round = 0;

  while (round < MAX_ROUNDS) {
    round++;

    const parts = candidate?.content?.parts ?? [];
    const functionCalls = parts.filter(
      (p): p is Part & { functionCall: NonNullable<Part["functionCall"]> } =>
        p.functionCall !== undefined
    );

    if (functionCalls.length === 0) break;

    const toolResponses: FunctionResponsePart[] = await Promise.all(
      functionCalls.map(async (part) => {
        const { name, args } = part.functionCall;
        process.stderr.write(
          `  [tool] ${name}(${JSON.stringify(args ?? {}).slice(0, 120)})\n`
        );

        let result: unknown;
        try {
          result = await dispatchTool(
            name,
            (args ?? {}) as Record<string, unknown>
          );
        } catch (err) {
          result = { error: String(err) };
        }

        return {
          functionResponse: {
            name,
            response: { result },
          },
        } satisfies FunctionResponsePart;
      })
    );

    response = await chat.sendMessage(toolResponses);
    candidate = response.response.candidates?.[0];
  }

  const textParts = (candidate?.content?.parts ?? [])
    .filter((p): p is Part & { text: string } => p.text !== undefined)
    .map((p) => p.text)
    .join("\n");

  return textParts || "(No response generated)";
}
