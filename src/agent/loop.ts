import Anthropic from "@anthropic-ai/sdk";
import { config } from "../config";
import { log } from "../log";
import { dynamicSystem, STATIC_SYSTEM } from "./prompt";
import { executeTool, tools, type ToolContext } from "./tools";

const client = new Anthropic({ timeout: 20_000, maxRetries: 2 });

export class AgentError extends Error {}

/**
 * Manual tool-use loop: we own the loop so we can inject the customer identity,
 * cap the number of turns, and log every tool call for the live demo.
 */
export async function runAgent(ctx: ToolContext, userText: string): Promise<string> {
  const messages: Anthropic.MessageParam[] = [...ctx.session.history, { role: "user", content: userText }];
  const system: Anthropic.TextBlockParam[] = [
    { type: "text", text: STATIC_SYSTEM, cache_control: { type: "ephemeral" } },
    { type: "text", text: await dynamicSystem(ctx.userId, ctx.session) },
  ];

  for (let turn = 1; turn <= config.maxAgentTurns; turn++) {
    const t0 = Date.now();
    const res = await client.messages.create({
      model: config.model,
      max_tokens: 2048,
      // Short chat turns: no thinking keeps WhatsApp latency low (allowed on Haiku 5.5 at effort high or below)
      thinking: { type: "disabled" },
      output_config: { effort: "low" },
      system,
      tools,
      messages,
    });
    log.info(
      {
        turn,
        ms: Date.now() - t0,
        stop: res.stop_reason,
        in: res.usage.input_tokens,
        out: res.usage.output_tokens,
        cache_read: res.usage.cache_read_input_tokens,
        cache_write: res.usage.cache_creation_input_tokens,
      },
      "claude",
    );

    if (res.stop_reason === "refusal") throw new AgentError("refusal");

    const toolUses = res.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    if (toolUses.length === 0) {
      const text = res.content
        .filter((b): b is Anthropic.TextBlock => b.type === "text")
        .map((b) => b.text)
        .join("\n")
        // Safety net for the prompt's no-dash rule
        .replace(/[ \t]*[—–][ \t]*/g, " - ")
        .trim();
      if (!text) throw new AgentError("empty reply");
      return text;
    }
    if (res.stop_reason === "max_tokens") throw new AgentError("tool input truncated");

    messages.push({ role: "assistant", content: res.content });

    // Sequential on purpose: cart tools mutate session state
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const call of toolUses) {
      const t1 = Date.now();
      const { result, isError } = await executeTool(call.name, call.input, ctx);
      log.info({ tool: call.name, input: call.input, ms: Date.now() - t1, error: isError || undefined }, "tool");
      results.push({ type: "tool_result", tool_use_id: call.id, content: JSON.stringify(result), is_error: isError });
    }
    messages.push({ role: "user", content: results });
  }

  throw new AgentError(`no final answer after ${config.maxAgentTurns} turns`);
}
