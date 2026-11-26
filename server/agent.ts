import type { ChatMessage } from "../shared/chat.ts";
import type { Task } from "../shared/task.ts";
import { planWithModel } from "./model.ts";
import { clarificationPlan, parseRule, resolveReference } from "./rules.ts";
import { normalize, planSchema, type TaskPlan } from "./task-plan.ts";
import type { TaskStore } from "./task-store.ts";

export type { ChatMessage } from "../shared/chat.ts";

interface AgentDependencies {
  tasks: TaskStore;
  planner?: (messages: ChatMessage[], tasks: Task[]) => Promise<unknown>;
}

function formatTasks(tasks: Task[]): string {
  return tasks
    .map(
      (task, index) =>
        `${index + 1}. ${task.done ? "✓" : "○"} ${task.title.replace(/\s/gu, " ")} · #${task.id.slice(0, 8)}`,
    )
    .join("\n");
}

function findTasks(tasks: Task[], query: string): Task[] {
  if (query.startsWith("#")) {
    if (!/^#[\da-f-]{8,36}$/iu.test(query)) return [];
    return tasks.filter((task) => task.id.startsWith(query.slice(1)));
  }
  const needle = normalize(query);
  if (!needle) return [];
  const exact = tasks.filter((task) => normalize(task.title) === needle);
  if (exact.length) return exact;
  // 保守地使用子串匹配；不使用相似度阈值，避免改到相近但无关的任务。
  return tasks.filter((task) => normalize(task.title).includes(needle));
}

function execute(plan: TaskPlan, tasks: TaskStore, messages: ChatMessage[]): string {
  if (plan.action === "clarify") return plan.question;
  const current = tasks.list();
  if (plan.action === "list") {
    const filtered = current.filter(
      (task) => plan.filter === "all" || task.done === (plan.filter === "done"),
    );
    if (!current.length) return "清单还是空的。告诉我「帮我记一下买牛奶」，就能添加第一条待办。";
    if (!filtered.length)
      return plan.filter === "done" ? "还没有已完成的任务。" : "没有未完成的任务，事情都做完了！";
    const pending = current.filter((task) => !task.done).length;
    return `你的清单：${pending} 条待办，${current.length - pending} 条已完成。\n${formatTasks(filtered)}`;
  }
  if (plan.action === "create") {
    const duplicate = current.find((task) => normalize(task.title) === normalize(plan.title));
    if (duplicate) {
      return `清单里已经有「${duplicate.title}」，${duplicate.done ? "它已经完成；需要重做可以说“恢复待办”。" : "没有重复添加。"}\n${formatTasks([duplicate])}`;
    }
    const created = tasks.create(plan.title);
    return `已记下「${created.title}」。\n${formatTasks([created])}`;
  }

  if (/^(?:全部|所有|全部任务|所有任务|清单|所有待办|全部待办)$/u.test(plan.query)) {
    return "为避免误操作，请逐条指定要处理的任务。可以先说「看看清单」。";
  }
  const query = resolveReference(plan.query, messages);
  if (!query) return "没能确定你指的是哪条任务。请先查看清单，再告诉我任务名称或编号。";
  const matches = findTasks(current, query);
  if (!matches.length)
    return `没有找到「${plan.query}」，本轮没有修改清单。可以说「看看清单」确认名称。`;
  if (matches.length > 1) {
    return `找到多条匹配任务，请说「第几个」或使用 #编号，确认要${plan.action === "delete" ? "删除" : "修改"}哪一条：\n${formatTasks(matches)}`;
  }
  const task = matches[0];
  if (plan.action === "delete") {
    return tasks.remove(task.id)
      ? `已删除「${task.title}」。`
      : "这条任务已不存在，本轮没有删除其他任务。";
  }
  if (plan.action === "rename") {
    if (
      current.some(
        (other) => other.id !== task.id && normalize(other.title) === normalize(plan.title),
      )
    ) {
      return `已有同名任务「${plan.title}」，请换一个名称。`;
    }
    const updated = tasks.update(task.id, { title: plan.title });
    return updated
      ? `已将「${task.title}」改名为「${updated.title}」。\n${formatTasks([updated])}`
      : "任务已不存在，请重新查看清单。";
  }
  const done = plan.action === "complete";
  if (task.done === done)
    return `「${task.title}」已经是${done ? "已完成" : "待办"}状态。\n${formatTasks([task])}`;
  const updated = tasks.update(task.id, { done });
  return updated
    ? `已${done ? "完成" : "恢复待办"}「${task.title}」。\n${formatTasks([updated])}`
    : "任务已不存在，请重新查看清单。";
}

export function createAgent({ tasks, planner }: AgentDependencies) {
  const planUnknown = planner ?? (process.env.DEEPSEEK_API_KEY ? planWithModel : undefined);
  return async function reply(messages: ChatMessage[]): Promise<string> {
    const text = messages.at(-1)?.content.trim() || "";
    if (!text) return "请告诉我需要记录或处理的任务。";
    let candidate: unknown = clarificationPlan(messages) ?? parseRule(text);
    if (!candidate && planUnknown) {
      try {
        candidate = await planUnknown(messages, tasks.list());
      } catch {
        return "模型服务暂时不可用，本轮没有执行操作。可以稍后重试，或使用「添加买牛奶」「看看清单」这样的明确指令。";
      }
    }
    if (!candidate) {
      return "这句话我还没确定该怎么处理，本轮没有修改清单。可以说「帮我记一下买牛奶」「看看清单」「牛奶买好了」或「删除取快递」。复杂表达需要在 .env 中配置 DeepSeek；日期提醒和批量操作暂不支持。";
    }
    const parsed = planSchema.safeParse(candidate);
    if (!parsed.success)
      return "指令不完整或任务名称超过 200 个字符，本轮没有修改清单。请补充一个明确的任务名称。";
    // 模型只负责提出操作，校验、匹配、持久化和成功回复都由服务端完成。
    return execute(parsed.data, tasks, messages);
  };
}
