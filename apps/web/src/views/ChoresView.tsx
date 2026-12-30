import { useEffect, useRef, useState } from 'react';
import { Card, Empty, Skeleton } from '../components/Card';
import { useRoute } from '../lib/navigation';
import type { TodoList } from '../lib/types';
import { TodoError, TodoItems, useTodos, type TodosApi } from '../widgets/todos';
import type { ViewProps } from './registry';

/**
 * Which list is selected: the one the Home To-do buttons navigated here with
 * (every navigation carries a new nonce, so picking the same list again
 * after going back Home re-selects it), else none. Pure; exported for tests.
 */
export function selectedListFor(lists: ReadonlyArray<Pick<TodoList, 'entity_id'>>, wanted: string | null | undefined): string | null {
  if (!wanted) return null;
  return lists.some((l) => l.entity_id === wanted) ? wanted : null;
}

/** Chores view: every to-do list side by side, with progress. */
export function ChoresView({ config }: ViewProps) {
  const t = useTodos(config);
  const route = useRoute('chores');
  const [wanted, setWanted] = useState<string | null>(route?.todoList ?? null);
  const nonce = route?.nonce ?? 0;
  const lastNonce = useRef(nonce);
  useEffect(() => {
    if (nonce === lastNonce.current) return;
    lastNonce.current = nonce;
    setWanted(route?.todoList ?? null);
  }, [nonce, route?.todoList]);

  const lists = t.r.data?.lists ?? [];
  const selected = selectedListFor(lists, wanted);
  const cardRefs = useRef(new Map<string, HTMLElement>());
  useEffect(() => {
    if (!selected) return;
    cardRefs.current.get(selected)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [selected, nonce, lists.length]);

  if (!config.widgets.todos) return <Empty>No to-do lists configured.</Empty>;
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
            <div
              key={l.entity_id}
              ref={(el) => {
                if (el) cardRefs.current.set(l.entity_id, el);
                else cardRefs.current.delete(l.entity_id);
              }}
              className={`flex min-h-0 flex-col rounded-[22px] ${l.entity_id === selected ? 'chore-selected' : ''}`}
              data-list={l.entity_id}
              data-selected={l.entity_id === selected ? 'true' : undefined}
              aria-current={l.entity_id === selected ? 'true' : undefined}
            >
              <ChoreCard list={l} t={t} />
            </div>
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
      className="min-h-0 flex-1"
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
