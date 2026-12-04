import {
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/base.css";
import { useMemo } from "react";
import type { TaskStatus } from "@kdsah-hq/shared";
import { useT } from "../../app/prefs.js";
import { Button } from "../../components/Button.js";
import type { ProjectState } from "../../data/selectors.js";
import { lockEdges, layoutGraph, NODE_H, NODE_W, reasonsOf } from "./model.js";

/** What a task node shows. */
interface TaskData extends Record<string, unknown> {
  id: string;
  title: string;
  role: string;
  status: string;
  draft: boolean;
  holdsLock: boolean;
}

/** What a milestone's column label shows. */
interface ColumnData extends Record<string, unknown> {
  id: string;
  title: string;
  width: number;
}

/** A task on the graph: id, title, role and state; drafts dashed; a lock mark on lock holders. */
const TaskNode = ({ data }: NodeProps<Node<TaskData>>) => {
  const t = useT();
  return (
    <div
      className={[
        "flex flex-col gap-0.5 rounded-sm bg-surface px-2.5 py-2 text-xs text-text",
        data.draft ? "border-2 border-dashed border-border-input" : "border-2 border-border",
      ].join(" ")}
      style={{ width: NODE_W, height: NODE_H }}
    >
      <Handle type="target" position={Position.Left} className="!opacity-0" isConnectable={false} />
      <span className="flex items-baseline justify-between gap-2 overflow-hidden whitespace-nowrap">
        <span className="num text-text-muted">{data.id}</span>
        <span className="truncate text-text-muted">
          {data.draft ? t("plan.graph.draft") : t(`plan.col.${data.status as TaskStatus}`)}
          {data.holdsLock ? ` · ${t("plan.graph.lock")}` : ""}
        </span>
      </span>
      <span className="truncate font-medium" lang="en">
        {data.title}
      </span>
      <span className="text-text-muted">{data.role}</span>
      <Handle
        type="source"
        position={Position.Right}
        className="!opacity-0"
        isConnectable={false}
      />
    </div>
  );
};

/** A milestone's column label: no handles, nothing connects to it. */
const ColumnNode = ({ data }: NodeProps<Node<ColumnData>>) => (
  <div className="plan-column-label border-b-2 border-border pb-1" style={{ width: data.width }}>
    <span className="num">{data.id}</span> <span lang="en">{data.title}</span>
  </div>
);

const NODE_TYPES = { task: TaskNode, column: ColumnNode };

/** Zoom controls with translated labels (React Flow's own are English only). */
const Zoom = () => {
  const t = useT();
  const flow = useReactFlow();
  return (
    <div className="absolute top-2 right-2 z-10 flex gap-1">
      <Button size="sm" onClick={() => void flow.zoomIn()} aria-label={t("plan.graph.zoomIn")}>
        +
      </Button>
      <Button size="sm" onClick={() => void flow.zoomOut()} aria-label={t("plan.graph.zoomOut")}>
        −
      </Button>
      <Button size="sm" onClick={() => void flow.fitView()}>
        {t("plan.graph.fit")}
      </Button>
    </div>
  );
};

/**
 * The dependency graph (§1.15, P3-06 part B): milestones as columns, tasks by the depth of their needs,
 * `needs` as edges, dashed edges from a lock holder to the task it keeps waiting; the draft plan's
 * tasks dashed. Every fact here is also on the Board, which keyboard and screen-reader users can use.
 */
export const PlanGraph = ({ state }: { state: ProjectState }) => {
  const t = useT();
  const { nodes, edges, columns } = useMemo(() => {
    const reasons = reasonsOf(state);
    const locks = lockEdges(reasons);
    const holders = new Set(locks.map((l) => l.from));
    const approved = Object.values(state.tasks);
    const drafts = Object.values(state.draftTasks).filter((d) => state.tasks[d.id] === undefined);
    const all = [...approved, ...drafts];
    const order = [
      ...Object.values(state.milestones)
        .sort((a, b) => a.position - b.position)
        .map((m) => m.id),
      ...Object.values(state.draftMilestones)
        .sort((a, b) => a.position - b.position)
        .map((m) => m.id),
    ];
    const layout = layoutGraph(all, order);
    const byId = new Map<string, (typeof all)[number]>(all.map((task) => [task.id, task]));
    const flowNodes: Node<TaskData>[] = layout.nodes.map((placed) => {
      const task = byId.get(placed.id);
      const draft = state.tasks[placed.id] === undefined;
      return {
        id: placed.id,
        type: "task",
        position: { x: placed.x, y: placed.y + 40 },
        draggable: false,
        selectable: false,
        data: {
          id: placed.id,
          title: task?.title ?? placed.id,
          role: task?.role ?? "",
          status: draft ? "draft" : (state.tasks[placed.id]?.status ?? "todo"),
          draft,
          holdsLock: holders.has(placed.id),
        },
      };
    });
    const flowEdges: Edge[] = [
      ...all.flatMap((task) =>
        task.needs
          .filter((need) => byId.has(need))
          .map((need) => ({
            id: `need:${need}->${task.id}`,
            source: need,
            target: task.id,
            className: "plan-edge-need",
            markerEnd: { type: MarkerType.ArrowClosed, color: "var(--text-muted)" },
          })),
      ),
      ...locks.map((lock) => ({
        id: `lock:${lock.from}->${lock.to}`,
        source: lock.from,
        target: lock.to,
        className: "plan-edge-lock",
        markerEnd: { type: MarkerType.ArrowClosed, color: "var(--accent)" },
      })),
    ];
    return { nodes: flowNodes, edges: flowEdges, columns: layout.columns };
  }, [state]);

  const titles = new Map<string, string>(
    [...Object.values(state.milestones), ...Object.values(state.draftMilestones)].map((m) => [
      m.id,
      m.title,
    ]),
  );

  return (
    <section className="flex flex-col gap-2" aria-label={t("plan.graph.label")} data-testid="graph">
      <p className="text-xs text-text-muted">{t("plan.graph.legend")}</p>
      <div className="relative h-[560px] overflow-hidden rounded-md border border-panel-edge bg-panel-bg">
        <ReactFlowProvider>
          <Zoom />
          <ReactFlow
            nodes={[
              ...columns.map((c): Node<ColumnData> => ({
                id: `col:${c.milestoneId}`,
                type: "column",
                position: { x: c.x, y: 0 },
                draggable: false,
                selectable: false,
                connectable: false,
                data: { id: c.milestoneId, title: titles.get(c.milestoneId) ?? "", width: c.width },
              })),
              ...nodes,
            ]}
            edges={edges}
            nodeTypes={NODE_TYPES}
            nodesDraggable={false}
            nodesConnectable={false}
            elementsSelectable={false}
            // The Board is the accessible view: the graph adds no tab stops and no English-only
            // announcements (React Flow's keyboard layer speaks of selecting and deleting nodes).
            nodesFocusable={false}
            edgesFocusable={false}
            disableKeyboardA11y
            // The page scrolls under the wheel; the buttons zoom.
            zoomOnScroll={false}
            preventScrolling={false}
            fitView
            minZoom={0.2}
            maxZoom={1.5}
            proOptions={{ hideAttribution: true }}
          />
        </ReactFlowProvider>
      </div>
    </section>
  );
};
