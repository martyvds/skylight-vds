import type { ReactElement, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { demoConfig, demoTodos } from '../src/lib/demo';
import { NavigationProvider, nextRoute, useRoute, type Route } from '../src/lib/navigation';
import { ChoresView, selectedListFor } from '../src/views/ChoresView';
import { remainingCount, TodoButtons } from '../src/widgets/todos';

/** Every element in a (function-component-free) React tree. */
function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (!node || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(elements);
  const el = node as ReactElement<{ children?: ReactNode }>;
  return [el as ReactElement<Record<string, unknown>>, ...elements(el.props?.children)];
}

describe('Home To-do buttons', () => {
  const lists = demoTodos().lists;

  it('render label + open count for every list, wrap instead of scrolling, >= 48 px', () => {
    const html = renderToStaticMarkup(<TodoButtons lists={lists} configured={lists.length} onOpen={() => undefined} />);
    expect(html).toContain('flex flex-wrap gap-1.5');
    expect(html).not.toContain('scroll-x');
    expect(html.match(/<button/g)).toHaveLength(lists.length);
    expect((html.match(/ touch /g) ?? []).length).toBe(lists.length);
    for (const l of lists) {
      expect(html).toContain(`>${l.label}</span>`);
      expect(html).toContain(`data-list="${l.entity_id}"`);
    }
    expect(html).not.toContain('role="checkbox"'); // no items on Home
    const r = remainingCount(lists[0]!);
    expect(html).toContain(`>${r === 0 ? '✓' : r}</span>`);
  });

  it('a tap opens that list (onOpen with its entity id)', () => {
    const onOpen = vi.fn();
    const tree = TodoButtons({ lists, configured: lists.length, onOpen });
    const buttons = elements(tree).filter((e) => e.type === 'button');
    expect(buttons).toHaveLength(lists.length);
    (buttons[1]!.props.onClick as () => void)();
    expect(onOpen).toHaveBeenCalledWith(lists[1]!.entity_id);
  });

  it('placeholder states', () => {
    expect(renderToStaticMarkup(<TodoButtons lists={null} configured={0} onOpen={() => undefined} />)).toContain('No lists configured');
    expect(renderToStaticMarkup(<TodoButtons lists={null} configured={2} onOpen={() => undefined} />)).toContain('h-12');
  });
});

describe('navigation route state', () => {
  it('every navigation gets a new nonce, so the same list can be selected again', () => {
    const a = nextRoute(0, 'chores', { todoList: 'todo.kid_1_daily' });
    const b = nextRoute(a.nonce, 'chores', { todoList: 'todo.kid_1_daily' });
    expect(a).toEqual({ view: 'chores', todoList: 'todo.kid_1_daily', nonce: 1 });
    expect(b.nonce).toBe(2);
    expect(b.todoList).toBe(a.todoList);
  });

  it('useRoute only returns route state addressed to that view', () => {
    function Probe({ view }: { view: 'chores' | 'home' }) {
      const r = useRoute(view);
      return <span>{r ? r.todoList : 'none'}</span>;
    }
    const route: Route = { view: 'chores', todoList: 'todo.groceries', nonce: 3 };
    const wrap = (v: 'chores' | 'home') =>
      renderToStaticMarkup(
        <NavigationProvider value={{ navigate: () => undefined, route }}>
          <Probe view={v} />
        </NavigationProvider>,
      );
    expect(wrap('chores')).toContain('todo.groceries');
    expect(wrap('home')).toContain('none');
  });

  it('selectedListFor ignores unknown lists', () => {
    const lists = demoTodos().lists;
    expect(selectedListFor(lists, 'todo.kid_2_daily')).toBe('todo.kid_2_daily');
    expect(selectedListFor(lists, 'todo.nope')).toBeNull();
    expect(selectedListFor(lists, null)).toBeNull();
  });
});

describe('Chores view opened from Home', () => {
  afterEach(() => {
    delete (globalThis as { localStorage?: unknown }).localStorage;
  });

  it('highlights the list passed in the route', () => {
    // Cached /api/todos so the view renders its lists without a fetch.
    const store = new Map<string, string>([
      ['skylight-dashboard:v2:api/todos', JSON.stringify({ data: demoTodos(), savedAt: Date.now() })],
    ]);
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
    const cfg = demoConfig();
    const html = renderToStaticMarkup(
      <NavigationProvider value={{ navigate: () => undefined, route: { view: 'chores', todoList: 'todo.kid_2_daily', nonce: 1 } }}>
        <ChoresView config={cfg} />
      </NavigationProvider>,
    );
    expect(html).toMatch(/chore-selected" data-list="todo.kid_2_daily" data-selected="true" aria-current="true"/);
    expect(html.match(/data-selected="true"/g)).toHaveLength(1);
    const plain = renderToStaticMarkup(<ChoresView config={cfg} />);
    expect(plain).not.toContain('data-selected');
  });
});
