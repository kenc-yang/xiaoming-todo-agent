import { z } from "zod";

const title = z.string().trim().min(1).max(200);
const query = z.string().trim().min(1).max(300);

export const planSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("create"), title }),
  z.strictObject({
    action: z.literal("list"),
    filter: z.enum(["all", "pending", "done"]).default("all"),
  }),
  z.strictObject({ action: z.literal("complete"), query }),
  z.strictObject({ action: z.literal("reopen"), query }),
  z.strictObject({ action: z.literal("delete"), query }),
  z.strictObject({ action: z.literal("rename"), query, title }),
  z.strictObject({ action: z.literal("clarify"), question: z.string().trim().min(1).max(500) }),
]);

export type TaskPlan = z.infer<typeof planSchema>;

export function normalize(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s，。！？、,.!?“”「」『』"']/gu, "");
}
