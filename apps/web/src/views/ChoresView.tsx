import { Card, Empty, Skeleton } from '../components/Card';
import type { TodoList } from '../lib/types';
import { TodoError, TodoItems, useTodos, type TodosApi } from '../widgets/todos';
import type { ViewProps } from './registry';

/** Chores view: every to-do list side by side, with progress. */
export function ChoresView({ config }: ViewProps) {
  const t = useTodos(config);
  if (!config.widgets.todos) return <Empty>No to-do lists configured.</Empty>;
  const lists = t.r.data?.lists ?? [];
  const cols = Math.min(4, Math.max(1, lists.length));
  return (
    <div className="flex h-full min-h-0 flex-col">
      {!t.r.data ? (
        <div className="glass p-4">
          <Skeleton lines={6} />
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-rows-1 gap-3" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
          {lists.map((l) => (
            <ChoreCard key={l.entity_id} list={l} t={t} />
          ))}
        </div>
      )}
      <TodoError error={t.error} />
    </div>
  );
}

function ChoreCard({ list, t }: { list: TodoList; t: TodosApi }) {
  const done = list.items.filter((i) => i.status === 'completed').length;
  const total = list.items.length;
  const pct = total === 0 ? 100 : Math.round((done / total) * 100);
  const title = list.person && list.person !== list.label ? `${list.label} · ${list.person}` : list.label;
  return (
    <Card
      title={title}
      status={t.r.status}
      updatedAt={t.r.updatedAt}
      className="min-h-0"
      action={
        <span className={`text-xs tabular-nums ${done === total ? 'text-emerald-200' : 'text-white/55'}`}>
          {done}/{total}
        </span>
      }
    >
      <div className="mb-3 h-1.5 overflow-hidden rounded-full bg-white/10">
        <div className="h-full rounded-full bg-emerald-400/80" style={{ width: `${pct}%` }} />
      </div>
      <TodoItems list={list} toggle={t.toggle} large />
    </Card>
  );
}
