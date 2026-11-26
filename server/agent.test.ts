import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import express from "express";
import OpenAI from "openai";
import type { ChatMessage } from "../shared/chat.ts";
import { createAgent } from "./agent.ts";
import { createApp } from "./app.ts";
import { parseModelToolCall, planWithModel } from "./model.ts";
import { createJsonTaskStore } from "./task-store.ts";

async function setup(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "xiaoming-agent-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = join(directory, "tasks.json");
  const tasks = createJsonTaskStore(filename);
  // 测试不访问网络，未知表达由固定的澄清策略处理。
  const reply = createAgent({
    tasks,
    planner: async () => ({ action: "clarify", question: "请明确要处理的任务。" }),
  });
  const messages: ChatMessage[] = [];
  async function say(content: string) {
    messages.push({ role: "user", content });
    const answer = await reply(messages);
    messages.push({ role: "assistant", content: answer });
    return answer;
  }
  return { tasks, filename, messages, say };
}

test("README 六轮验收通过真实聊天 API，重新加载存储后任务仍保留", async (t) => {
  const { tasks, filename } = await setup(t);
  const app = createApp({ tasks, reply: createAgent({ tasks }) });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server[Symbol.asyncDispose]());
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const messages: ChatMessage[] = [];
  async function say(content: string) {
    messages.push({ role: "user", content });
    const response = await fetch(`http://127.0.0.1:${port}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    messages.push({ role: "assistant", content: body.reply });
    return body.reply as string;
  }
  assert.match(await say("帮我记一下买牛奶"), /已记下「买牛奶」/u);
  assert.match(await say("再记一条取快递"), /已记下「取快递」/u);
  assert.match(await say("我有哪些任务？"), /2 条待办，0 条已完成/u);
  assert.match(await say("牛奶买好了"), /已完成「买牛奶」/u);
  assert.deepEqual(
    tasks.list().map(({ title, done }) => ({ title, done })),
    [
      { title: "买牛奶", done: true },
      { title: "取快递", done: false },
    ],
  );
  assert.match(await say("取快递这条删掉吧"), /已删除「取快递」/u);
  assert.match(await say("再给我看看清单"), /0 条待办，1 条已完成/u);
  const reloaded = createJsonTaskStore(filename);
  const afterRestart = createAgent({ tasks: reloaded });
  const answer = await afterRestart([{ role: "user", content: "看看清单" }]);
  assert.match(answer, /✓ 买牛奶/u);
  assert.doesNotMatch(answer, /取快递/u);
  assert.equal(reloaded.list().length, 1);
});

test("中文动宾倒装、重复添加、重复完成、改名和恢复待办", async (t) => {
  const { tasks, say } = await setup(t);
  await say("帮我记一下洗衣服");
  assert.match(await say("帮我记一下洗衣服"), /没有重复添加/u);
  assert.equal(tasks.list().length, 1);
  assert.match(await say("衣服洗好了"), /已完成「洗衣服」/u);
  assert.match(await say("衣服洗好了"), /已经是已完成/u);
  assert.match(await say("把洗衣服改成洗床单"), /改名为「洗床单」/u);
  assert.match(await say("把洗床单恢复为待办"), /已恢复待办/u);
  assert.deepEqual(
    tasks.list().map(({ title, done }) => ({ title, done })),
    [{ title: "洗床单", done: false }],
  );
});

test("多条匹配先澄清，再按上一轮序号操作而不是任务的当前顺序", async (t) => {
  const { tasks, say } = await setup(t);
  await say("添加买鲜牛奶");
  await say("添加买脱脂牛奶");
  const ids = tasks.list().map((task) => task.id);
  assert.match(await say("删除牛奶"), /找到多条匹配任务/u);
  assert.equal(tasks.list().length, 2);
  tasks.create("取快递");
  assert.match(await say("第二个"), /已删除「买脱脂牛奶」/u);
  assert.equal(tasks.list().length, 2);
  assert.equal(tasks.list()[0].id, ids[0]);
  assert.equal(tasks.list()[1].title, "取快递");
});

test("保留标题本身的“任务”字样，并正确区分完成与未完成指令", async (t) => {
  const { tasks, say } = await setup(t);
  await say("添加训练");
  await say("添加训练任务");
  assert.match(await say("把训练任务标记为完成"), /已完成「训练任务」/u);
  assert.equal(tasks.list()[0].done, false);
  assert.equal(tasks.list()[1].done, true);
  assert.match(await say("把训练任务标记为未完成"), /已恢复待办「训练任务」/u);
  assert.equal(tasks.list()[1].done, false);
  await say("训练任务完成了？");
  assert.equal(tasks.list()[1].done, false);
});

test("指代来自最后一次展示；候选被删除后不误操作其他任务", async (t) => {
  const { tasks, say } = await setup(t);
  await say("添加买牛奶");
  await say("添加取快递");
  await say("看看清单");
  const first = tasks.list()[0];
  tasks.remove(first.id);
  assert.match(await say("完成第一条"), /没有找到/u);
  assert.equal(tasks.list()[0].done, false);
  await say("看看清单");
  assert.match(await say("完成它"), /已完成「取快递」/u);
});

test("不存在、空标题、超长标题、批量删除、含否定/假设的输入不会误写", async (t) => {
  const { tasks, say } = await setup(t);
  await say("添加买牛奶");
  const before = tasks.list();
  assert.match(await say("删除取快递"), /没有找到/u);
  assert.match(await say("帮我记一下"), /想记什么/u);
  assert.match(await say(`添加${"字".repeat(201)}`), /超过 200/u);
  assert.match(await say("删除全部任务"), /逐条指定/u);
  for (const input of [
    "不要删除买牛奶",
    "如果买牛奶完成了",
    "牛奶还没买好",
    "今天有哪些任务到期？",
    "牛奶买好了？",
    "删除 #",
    "删除 ！！！",
    "提醒我明天八点买牛奶",
  ]) {
    await say(input);
  }
  assert.deepEqual(tasks.list(), before);
});

test("筛选区分待办和已完成；空清单和未命中分类回复准确", async (t) => {
  const { say } = await setup(t);
  assert.match(await say("看看清单"), /清单还是空的/u);
  await say("添加买牛奶");
  await say("添加取快递");
  await say("牛奶买好了");
  const done = await say("查看已完成的任务");
  assert.match(done, /✓ 买牛奶/u);
  assert.doesNotMatch(done, /取快递/u);
  const pending = await say("查看未完成的任务");
  assert.match(pending, /○ 取快递/u);
  assert.doesNotMatch(pending, /买牛奶/u);
});

test("语义规划拿到历史与真实快照，输出经校验后才执行", async (t) => {
  const { tasks } = await setup(t);
  tasks.create("买牛奶");
  const messages: ChatMessage[] = [{ role: "user", content: "牛奶已经拎回家啦" }];
  const reply = createAgent({
    tasks,
    planner: async (history, snapshot) => {
      assert.deepEqual(history, messages);
      assert.equal(snapshot[0].title, "买牛奶");
      return { action: "complete", query: "买牛奶" };
    },
  });
  assert.match(await reply(messages), /已完成「买牛奶」/u);
  assert.equal(tasks.list()[0].done, true);
});

test("模型失败、无效计划以及模糊结果均不写入数据", async (t) => {
  const { tasks } = await setup(t);
  tasks.create("买鲜牛奶");
  tasks.create("买脱脂牛奶");
  const before = tasks.list();
  const messages: ChatMessage[] = [{ role: "user", content: "处理一下那个" }];
  const invalid = createAgent({ tasks, planner: async () => ({ action: "delete", query: "" }) });
  assert.match(await invalid(messages), /本轮没有修改/u);
  const failed = createAgent({
    tasks,
    planner: async () => {
      throw new Error("timeout");
    },
  });
  assert.match(await failed(messages), /本轮没有执行/u);
  const ambiguous = createAgent({
    tasks,
    planner: async () => ({ action: "delete", query: "牛奶" }),
  });
  assert.match(await ambiguous(messages), /找到多条匹配/u);
  assert.deepEqual(tasks.list(), before);
});

test("模型工具协议拒绝伪成功、未知工具、额外字段和多个写操作", () => {
  const call = (name: string, args: string) => ({
    type: "function",
    function: { name, arguments: args },
  });
  assert.deepEqual(parseModelToolCall({ tool_calls: [call("complete", '{"query":"买牛奶"}')] }), {
    action: "complete",
    query: "买牛奶",
  });
  for (const message of [
    {},
    { tool_calls: [call("wipe_database", "{}")] },
    { tool_calls: [call("delete", '{"query":"买牛奶","done":true}')] },
    { tool_calls: [call("create", "not json")] },
    { tool_calls: [call("create", "[]")] },
    { tool_calls: [call("delete", '{"query":"买牛奶"}'), call("delete", '{"query":"取快递"}')] },
  ])
    assert.throws(() => parseModelToolCall(message));
});

test("真实 SDK 请求关闭思考模式并声明单工具计划，解析 HTTP 工具响应", async (t) => {
  const mock = express();
  mock.use(express.json());
  let requestBody:
    | {
        thinking: unknown;
        tool_choice: unknown;
        parallel_tool_calls: unknown;
        messages: { content: string }[];
        tools: { function: { name: string } }[];
      }
    | undefined;
  mock.post("/v1/chat/completions", (req, res) => {
    requestBody = req.body;
    res.json({
      id: "test-completion",
      object: "chat.completion",
      created: 0,
      model: "test-model",
      choices: [
        {
          index: 0,
          finish_reason: "tool_calls",
          message: {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "call_1",
                type: "function",
                function: { name: "complete", arguments: '{"query":"买牛奶"}' },
              },
            ],
          },
        },
      ],
    });
  });
  const server = mock.listen(0, "127.0.0.1");
  t.after(() => server[Symbol.asyncDispose]());
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const client = new OpenAI({
    apiKey: "test-only",
    baseURL: `http://127.0.0.1:${port}/v1`,
    maxRetries: 0,
  });
  const result = await planWithModel([{ role: "user", content: "牛奶已经拎回家啦" }], [], client);
  assert.deepEqual(result, { action: "complete", query: "买牛奶" });
  assert.ok(requestBody);
  assert.deepEqual(requestBody.thinking, { type: "disabled" });
  assert.equal(requestBody.tool_choice, "required");
  assert.equal(requestBody.parallel_tool_calls, false);
  assert.equal(requestBody.messages.at(-1)?.content, "牛奶已经拎回家啦");
  assert.ok(requestBody.tools.some((tool) => tool.function.name === "clarify"));
});
