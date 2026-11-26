import { useEffect, useState } from "react";
import type { Task } from "../shared/task.ts";

type Filter = "all" | "pending" | "done";

function isTaskList(value: unknown): value is Task[] {
  return (
    Array.isArray(value) &&
    value.every(
      (task) =>
        typeof task === "object" &&
        task !== null &&
        typeof task.id === "string" &&
        typeof task.title === "string" &&
        typeof task.done === "boolean",
    )
  );
}

export function TaskPanel({ revision }: { revision: number }) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [filter, setFilter] = useState<Filter>("all");
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void (async () => {
      try {
        const response = await fetch("/api/tasks", { signal: controller.signal });
        const body: unknown = await response.json();
        if (!response.ok || !isTaskList(body))
          throw new Error("暂时无法读取清单，请点击刷新重试。");
        if (!controller.signal.aborted) {
          setTasks(body);
          setError("");
        }
      } catch {
        if (!controller.signal.aborted) setError("暂时无法读取清单，请点击刷新重试。");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [revision, refresh]);

  const pending = tasks.filter((task) => !task.done).length;
  const visible = tasks.filter((task) => filter === "all" || task.done === (filter === "done"));

  return (
    <aside className="task-panel" aria-label="任务清单">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">留给重要的事</span>
          <h2>
            我的清单 <span>{tasks.length}</span>
          </h2>
        </div>
        <button
          className="refresh"
          onClick={() => setRefresh((value) => value + 1)}
          disabled={loading}
          aria-label="刷新清单"
        >
          ↻
        </button>
      </div>
      <div className="task-summary" aria-live="polite">
        {loading
          ? "正在同步清单…"
          : error
            ? "清单同步失败"
            : `${pending} 件待办 · ${tasks.length - pending} 件已完成`}
      </div>
      <div className="task-filters" role="group" aria-label="筛选任务">
        {(
          [
            ["all", "全部"],
            ["pending", "待办"],
            ["done", "已完成"],
          ] as const
        ).map(([value, label]) => (
          <button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>
            {label}
          </button>
        ))}
      </div>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : (
        <ul className="task-list" aria-busy={loading}>
          {visible.map((task) => (
            <li key={task.id} className={task.done ? "task done" : "task"}>
              <span className="task-mark" aria-label={task.done ? "已完成" : "待办"}>
                {task.done ? "✓" : "○"}
              </span>
              <div>
                <span className="task-title">{task.title}</span>
                <small>
                  #{task.id.slice(0, 8)} · {task.done ? "已完成" : "待办"}
                </small>
              </div>
            </li>
          ))}
          {!visible.length && !loading && (
            <li className="empty-tasks">
              {tasks.length
                ? "这个分类里还没有任务。"
                : "还没有任务。\n在对话中告诉小明，想记下什么。"}
            </li>
          )}
        </ul>
      )}
      <p className="panel-note">
        任务会自动保存。通过对话完成、改名或删除；也可以用 #编号指定任务。
      </p>
    </aside>
  );
}
