import type { ChatMessage } from "../shared/chat.ts";
import type { TaskPlan } from "./task-plan.ts";

const verbs = "买|洗|取|写|交|发|看|读|修|整理|预订";

function clean(text: string): string {
  return text
    .trim()
    .replace(/[。！？!?，,]+$/u, "")
    .replace(/^(?:请|麻烦)(?:你)?/u, "");
}

function target(text: string): string {
  return text
    .replace(/^(?:请)?(?:帮我|给我)?(?:把|将)?/u, "")
    .replace(/(?:这(?:件事|条任务|个任务|一条|条)|这个待办|这项任务)$/u, "")
    .trim();
}

// 只处理明确的句式；其余交给模型或让用户补充，不用关键词猜测写操作。
export function parseRule(text: string): TaskPlan | undefined {
  const value = clean(text);
  if (/^(?:你好|您好|嗨|hello|hi|帮助|怎么用|你能做什么)$/iu.test(value)) {
    return {
      action: "clarify",
      question:
        "你好，我是小明。告诉我「帮我记一下买牛奶」，也可以说「看看清单」「牛奶买好了」或「删除取快递」。",
    };
  }
  if (
    /(?:提醒|通知|到期|截止)/u.test(value) &&
    /(?:今天|明天|后天|每天|每周|点|分钟|小时|\d[:：]\d)/u.test(value)
  ) {
    return {
      action: "clarify",
      question:
        "我目前只能记录待办，不能设置到期日或定时通知。是否只把这件事记为普通待办？请说「添加」加上任务名称。",
    };
  }
  // 先识别只读查询，再把其他疑问句交给模型，避免将“完成了？”当成完成指令。
  if (
    !/(?:今天|明天|到期|优先级|紧急)/u.test(value) &&
    /^(?:我)?(?:有)?哪些(?:任务|待办)$|^(?:我)?有什么(?:任务|待办)$|^(?:再)?(?:给我|帮我)?(?:看看|看一下|查看|列出|列一下)(?:我(?:的)?)?(?:全部|所有|未完成|已完成|待完成)?(?:的)?(?:任务|待办|清单)$|^(?:任务清单|清单|待办|待办清单)$/u.test(
      value,
    )
  ) {
    return {
      action: "list",
      filter: /未完成|待完成/u.test(value) ? "pending" : /已完成/u.test(value) ? "done" : "all",
    };
  }
  if (/[?？]\s*$/u.test(text)) return undefined;
  if (/(?:然后|并且|同时|顺便|，|,|和|以及).*(?:删除|删掉|完成|添加|新增|记一下)/u.test(value))
    return undefined;
  // 多个动作、否定及假设语气不走快捷规则，避免把整句话误存为任务。
  if (
    /(?:然后|并且|同时|顺便|但是|如果|假如|不要|别帮|别删|不是|还没|没做完|没洗|没买|不用|取消删除|取消完成)/u.test(
      value,
    )
  ) {
    if (/^(.+?)(?:还没完成|没做完)$/u.test(value)) {
      return { action: "reopen", query: target(value.replace(/(?:还没完成|没做完)$/u, "")) };
    }
    if (/^(?:把|将)?(.+?)(?:取消完成|恢复待办)$/u.test(value)) {
      return { action: "reopen", query: target(value.replace(/(?:取消完成|恢复待办)$/u, "")) };
    }
    return undefined;
  }

  let match = value.match(
    /^(?:帮我|给我)?(?:再记一条|再记一下|记一下|记一条|记下|记录一下|添加待办|添加任务|添加|新增待办|新增任务|新增|新建任务|创建任务|提醒我)\s*[:：]?\s*(.*)$/u,
  );
  if (match) {
    const title = match[1].trim();
    return title
      ? { action: "create", title }
      : { action: "clarify", question: "想记什么事？例如：帮我记一下买牛奶。" };
  }
  match = value.match(/^(?:帮我)?(?:把|将)?(.+?)(?:改名为|重命名为|改成)\s*[「“"]?(.+?)[」”"]?$/u);
  if (match) return { action: "rename", query: target(match[1]), title: match[2].trim() };

  match = value.match(/^(?:帮我)?(?:删除|删掉|移除)\s*(.*)$/u);
  if (match) {
    const query = target(match[1]);
    return query
      ? { action: "delete", query }
      : { action: "clarify", question: "要删除哪一条？请告诉我任务名称或先查看清单。" };
  }
  match = value.match(/^(?:帮我)?(?:把|将)?(.+?)(?:删掉|删除|移除)(?:吧|了)?$/u);
  if (match) return { action: "delete", query: target(match[1]) };

  match = value.match(/^(?:帮我)?(?:把|将)?(.+?)(?:恢复为待办|恢复待办|标记为未完成|设为未完成)$/u);
  if (match) return { action: "reopen", query: target(match[1]) };
  match = value.match(
    /^(?:帮我)?(?:把|将)?(.+?)(?:标记为已完成|标记为完成|标记完成|设为完成|已经完成|完成了|做完了|搞定了|完成|搞定)$/u,
  );
  if (match) return { action: "complete", query: target(match[1]) };
  match = value.match(/^(?:完成|做完了|搞定了)\s*(.+)$/u);
  if (match) return { action: "complete", query: target(match[1]) };

  match = value.match(new RegExp(`^(.+?)(${verbs})(?:好|完)(?:了)?$`, "u"));
  if (match) return { action: "complete", query: `${match[2]}${match[1].replace(/^我/u, "")}` };
  match = value.match(new RegExp(`^我?(${verbs})(?:好|完)(.+?)了$`, "u"));
  if (match) return { action: "complete", query: `${match[1]}${match[2]}` };
  match = value.match(/^(.+?)好了$/u);
  if (match) return { action: "complete", query: target(match[1]) };

  return undefined;
}

export function listedReferences(messages: ChatMessage[]): string[] {
  const lastAssistant = messages.findLast((message) => message.role === "assistant");
  if (!lastAssistant) return [];
  return [...lastAssistant.content.matchAll(/^\d+\. [○✓] .+ · #([\w-]+)$/gmu)].map(
    (match) => match[1],
  );
}

export function ordinalIndex(text: string): number | undefined {
  const match = text.trim().match(/^第?([一二三四五六七八九十]|\d+)(?:个|条|项)(?:任务)?$/u);
  if (!match) return undefined;
  const chinese = "一二三四五六七八九十".indexOf(match[1]);
  return chinese >= 0 ? chinese : Number(match[1]) - 1;
}

export function resolveReference(query: string, messages: ChatMessage[]): string | undefined {
  const references = listedReferences(messages);
  const index = ordinalIndex(query);
  if (index !== undefined) return references[index] ? `#${references[index]}` : undefined;
  if (/^(?:它|这条|这个|这件事|刚才那条)$/u.test(query)) {
    return references.length === 1 ? `#${references[0]}` : undefined;
  }
  return query;
}

export function clarificationPlan(messages: ChatMessage[]): TaskPlan | undefined {
  const text = clean(messages.at(-1)?.content || "");
  const previousAssistant = messages
    .slice(0, -1)
    .findLast((message) => message.role === "assistant");
  if (!previousAssistant?.content.startsWith("找到多条匹配任务")) return undefined;
  if (ordinalIndex(text) === undefined && !/^#[\w-]+$/u.test(text)) return undefined;
  const previousUser = messages.slice(0, -1).findLast((message) => message.role === "user");
  const previous = previousUser ? parseRule(previousUser.content) : undefined;
  if (!previous || !["complete", "delete", "rename", "reopen"].includes(previous.action))
    return undefined;
  return { ...previous, query: text } as TaskPlan;
}
