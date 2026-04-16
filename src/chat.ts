/**
 * CLI entry point.
 *
 * Usage:
 *   npx ts-node src/chat.ts                  # interactive REPL
 *   echo "Your question" | npx ts-node src/chat.ts   # single-shot
 */

import "dotenv/config";
import * as readline from "readline";
import { ask } from "./gemini";

async function runInteractive(): Promise<void> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: process.stdin.isTTY,
  });

  const prompt = (q: string): Promise<string> =>
    new Promise((resolve) => rl.question(q, resolve));

  if (process.stdin.isTTY) {
    console.log("╔══════════════════════════════════════════════════╗");
    console.log("║  Robotic Imaging — CFO Financial Intelligence    ║");
    console.log("║  Powered by Gemini + Supabase                    ║");
    console.log("║  Type your question and press Enter.             ║");
    console.log('║  Type "exit" to quit.                            ║');
    console.log("╚══════════════════════════════════════════════════╝\n");
  }

  const processQuestion = async (question: string): Promise<void> => {
    if (!question.trim()) return;
    console.log(`\nQ: ${question}`);
    console.log("─".repeat(60));
    try {
      const answer = await ask(question);
      console.log("\nA:", answer);
    } catch (err) {
      console.error("Error:", String(err));
    }
    console.log("\n" + "═".repeat(60) + "\n");
  };

  if (process.stdin.isTTY) {
    // Interactive REPL
    while (true) {
      const input = await prompt("You: ").catch(() => "exit");
      if (input.toLowerCase().trim() === "exit") break;
      await processQuestion(input);
    }
    rl.close();
  } else {
    // Piped / single-shot input
    const lines: string[] = [];
    rl.on("line", (line) => lines.push(line));
    rl.on("close", async () => {
      const question = lines.join(" ").trim();
      if (question) await processQuestion(question);
    });
  }
}

runInteractive().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
