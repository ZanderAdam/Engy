// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { setBoardLaneCollapsed, useCollapsedBoardLanes } from './use-collapsed-board-lanes';

describe('useCollapsedBoardLanes', () => {
  afterEach(() => {
    act(() => {
      setBoardLaneCollapsed('engy/initial', false);
      setBoardLaneCollapsed('carry/mono', false);
    });
  });

  it('[FR-TERMINAL-2220] should collapse and expand a lane and keep it across reads', () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    let lanes: readonly string[] = [];
    const root = createRoot(document.createElement('div'));
    act(() =>
      root.render(
        createElement(function Probe() {
          lanes = useCollapsedBoardLanes();
          return null;
        }),
      ),
    );

    act(() => setBoardLaneCollapsed('engy/initial', true));
    act(() => setBoardLaneCollapsed('carry/mono', true));
    expect(lanes).toEqual(['engy/initial', 'carry/mono']);
    expect(localStorage.getItem('engy:command-center-collapsed-lanes:v1')).toContain(
      'engy/initial',
    );

    act(() => setBoardLaneCollapsed('engy/initial', false));
    expect(lanes).toEqual(['carry/mono']);
    act(() => root.unmount());
  });
});
