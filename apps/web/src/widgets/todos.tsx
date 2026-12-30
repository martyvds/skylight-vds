import { useState } from 'react';
import { Card, Empty } from '../components/Card';
import { CheckIcon } from '../components/Icons';
import { api } from '../lib/api';
import { useNavigation } from '../lib/navigation';
import { demoTodos } from '../lib/demo';
import type { TodoItem, TodoList, TodosData, TodoStatus, UiConfig } from '../lib/types';
import { useResource, type Resource } from '../lib/useResource';

function setItemStatus(data: TodosData, entity: string, uid: string, status: TodoStatus): TodosData {
  return {
    ...data,
    lists: data.lists.map((l) =>
      l.entity_id !== entity ? l : { ...l, items: l.items.map((i) => (i.uid === uid ? { ...i, status } : i)) },
    ),
  };
}

export interface TodosApi {
  r: Resource<TodosData>;
  error: string | null;
  toggle: (entity: string, item: TodoItem) => Promise<void>;
}

/** Shared to-do resource + optimistic toggle (Home card and Chores view). */
export function useTodos(config: UiConfig): TodosApi {
  const r = useResource<TodosData>('api/todos', {
    intervalMs: 2 * 60_000,
    entities: config.todos.map((t) => t.entity_id),
    fallback: demoTodos,
  });
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);

  async function toggle(entity: string, item: TodoItem) {
    const key = `${entity}|${item.uid}`;
    if (pending[key]) return;
    const prev = item.status;
    const next: TodoStatus = prev === 'completed' ? 'needs_action' : 'completed';
    // Optimistic update first, then confirm with HA; roll back on failure.
    r.mutate((d) => setItemStatus(d, entity, item.uid, next));
    setPending((p) => ({ ...p, [key]: true }));
    setError(null);
    try {
      await api.toggleTodo(entity, item.uid, next);
    } catch (err) {
      r.mutate((d) => setItemStatus(d, entity, item.uid, prev));
      setError(`Couldn't update "${item.summary}"${err instanceof Error ? `: ${err.message}` : ''}`);
      window.setTimeout(() => setError(null), 5000);
    } finally {
      setPending((p) => {
        const copy = { ...p };
        delete copy[key];
        return copy;
      });
    }
  }

  return { r, error, toggle };
}

export function TodoItems({ list, toggle, large = false }: { list: TodoList; toggle: TodosApi['toggle']; large?: boolean }) {
  if (list.error) return <Empty>List unavailable</Empty>;
  if (list.items.length === 0) return <Empty>All clear!</Empty>;
  return (
    <ul className="scroll-y -mr-2 flex flex-1 flex-col gap-1.5 pr-2">
      {list.items.map((item) => {
        const done = item.status === 'completed';
        return (
          <li key={item.uid}>
            <button
              type="button"
              role="checkbox"
              aria-checked={done}
              onClick={() => void toggle(list.entity_id, item)}
              className={`pressable glass-chip flex w-full items-center gap-3 px-3 text-left ${large ? 'min-h-[60px]' : 'min-h-[52px]'}`}
            >
              <span
                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 ${
                  done ? 'border-emerald-300 bg-emerald-400/80 text-ink-950' : 'border-white/35'
                }`}
              >
                {done && <CheckIcon size={18} strokeWidth={3} />}
              </span>
              <span className={`truncate ${large ? 'text-[17px]' : 'text-[15px]'} ${done ? 'text-white/40 line-through' : 'text-white'}`}>
                {item.summary}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function TodoError({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <div className="mt-2 rounded-lg bg-rose-500/15 px-3 py-2 text-xs text-rose-100" role="alert">
      {error}
    </div>
  );
}

/** Open items left on a list (the count on its Home button). */
export function remainingCount(list: TodoList): number {
  return list.items.filter((it) => it.status !== 'completed').length;
}

/**
 * Home To-do card: only the list buttons (label + open count). A tap opens
 * the Chores tab with that list selected; items live on the Chores tab.
 * Buttons wrap onto more rows instead of scrolling sideways.
 */
export function TodosWidget({ config, className }: { config: UiConfig; className?: string }) {
  const { r } = useTodos(config);
  const { navigate } = useNavigation();
  return (
    <Card title="To-do" className={className} status={r.status} updatedAt={r.updatedAt} dense>
      <TodoButtons lists={r.data?.lists ?? null} configured={config.todos.length} onOpen={(id) => navigate('chores', { todoList: id })} />
    </Card>
  );
}

/** Card body (exported for tests). */
export function TodoButtons({
  lists,
  configured,
  onOpen,
}: {
  lists: TodoList[] | null;
  configured: number;
  onOpen: (entityId: string) => void;
}) {
  if (configured === 0) return <Empty>No lists configured</Empty>;
  if (!lists) return <div className="h-12 rounded-xl bg-white/5" />;
  if (lists.length === 0) return <Empty>No lists configured</Empty>;
  return (
    <div className="flex flex-wrap gap-1.5" data-todo-buttons="">
      {lists.map((l) => {
        const remaining = remainingCount(l);
        return (
          <button
            key={l.entity_id}
            type="button"
            onClick={() => onOpen(l.entity_id)}
            aria-label={`${l.label}: ${remaining === 0 ? 'all done' : `${remaining} open`}. Open in Chores`}
            data-list={l.entity_id}
            className="pressable touch glass-chip flex min-w-0 max-w-full flex-auto items-center justify-center gap-2 whitespace-nowrap rounded-xl px-3 text-sm font-medium text-white/75"
          >
            <span className="truncate">{l.label}</span>
            <span
              className={`shrink-0 rounded-full px-1.5 text-[11px] tabular-nums ${
                remaining === 0 ? 'bg-emerald-400/20 text-emerald-200' : 'bg-white/10 text-white/70'
              }`}
            >
              {l.error ? '!' : remaining === 0 ? '✓' : remaining}
            </span>
          </button>
        );
      })}
    </div>
  );
}
