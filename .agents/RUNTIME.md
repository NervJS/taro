# Mini program runtime

## Page ownership

Start at [createPageConfig](../packages/taro-runtime/src/dsl/common.ts).
Trace the page path, `Current.page` and router state through load and show.
The mount callback associates the page element with its native context and
starts the initial render. During unload, check when the framework finishes
unmounting and the element loses its context. For navigation races, record
the page instance at each callback and test returning to the same route.

## From a DOM mutation to setData

- [TaroNode](../packages/taro-runtime/src/dom/node.ts) handles tree operations.
  Inspect parent links and child order before looking at the serialized data.
  A queued value can be a function that calls [hydrate](../packages/taro-runtime/src/hydrate.ts)
  later. Check the final child list as well as the path captured at mutation time.
- [TaroRootElement](../packages/taro-runtime/src/dom/root.ts) queues payloads,
  schedules work when a context is present and coalesces updates. A parent
  reset can invalidate a pending descendant path. Inspect the final data
  after this filtering.
- Prerendering can return the collected data through a callback before
  any native write. For a normal render the initial update uses the page.
  Later updates can be split between
  the page and individual custom wrappers. Count calls per context and
  inspect paths relative to each wrapper. Check completion callbacks as
  well as `pendingUpdate`, which clears before native callbacks finish.
  For ordering problems trace [nextTick](../packages/taro-runtime/src/next-tick.ts).

## From a native event to a listener

The page's `eh` points to [eventHandler](../packages/taro-runtime/src/dom/event.ts).
After native event normalization, it looks up the node using the current
target's dataset `sid`, then its ID or the detail ID. Check that the node
still exists. Follow event construction, framework batching and dispatch
hooks. When a callback repeats, distinguish bubbling through two nodes from
a listener mutating registrations on one node.

Run focused cases such as `pnpm --filter @tarojs/runtime test tests/event-dispatch-mutation.spec.ts`.
The [Vitest config](../packages/taro-runtime/vitest.config.ts) aliases source
and enables optional features. For feature flags, transforms or framework
integration, also exercise the built consumer. A simulated Weapp VM cannot
establish native timing or behavior on a device.
