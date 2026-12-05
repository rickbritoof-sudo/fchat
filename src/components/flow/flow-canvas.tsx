"use client"

// Read-only canvas of an automation: trigger → steps → branches. The editor of the next
// steps will reuse it. Colors come from the app tokens, so it follows the visual identity.

import "@xyflow/react/dist/style.css"
import { Background, Handle, Position, ReactFlow, MarkerType, type Edge, type Node, type NodeProps } from "@xyflow/react"
import { useMemo } from "react"
import { FlagIcon, GitBranchIcon, MessageCircleIcon, ListChecksIcon, TagIcon, UserCheckIcon, ZapIcon } from "lucide-react"
import type { GraphNode } from "@/server/engine/graph"
import type { FlowView } from "@/lib/flow/layout"

export type FlowLabels = {
  trigger: string
  triggerText: string
  end: string
  followCheck: string
  collect: string
  yes: string
  no: string
  limit: string
  loop: string
  nodeNames: Record<string, string>
  buttonTeam: string
  fields: Record<string, string>
  /** "Condition" node: the name of each kind, and the channels by their code. */
  conditionKinds: Record<string, string>
  /** "Actions" step: its name and the name of each kind of action. */
  actions: string
  actionKinds: Record<string, string>
  channels: Record<string, string>
}

export type NodeStat = { reached: number; stuck: number }

type Data = {
  node: GraphNode | null
  kind: "trigger" | "end" | "node"
  labels: FlowLabels
  stat?: NodeStat
}

const cardBase = "w-[260px] rounded-2xl bg-card p-4 text-sm shadow-card"

// Icon in a pastel circle, color by step kind (see DESIGN.md): trigger blue, condition yellow, action green
const TONE = {
  trigger: "bg-[#E6EBFE] text-[#1F34B0]",
  condition: "bg-[#FBF0C4] text-[#6B5200]",
  action: "bg-[#DDF3E8] text-[#0F5C38]",
}
function Step({ tone, children }: { tone: keyof typeof TONE; children: React.ReactNode }) {
  return <span className={`grid size-7 shrink-0 place-items-center rounded-full [&_svg]:size-4 ${TONE[tone]}`}>{children}</span>
}

/** "120 reached · 8 stuck" over a step, when the page passes numbers. */
function FlowNode(props: NodeProps<Node<Data>>) {
  const stat = props.data.stat
  return (
    <div className="relative">
      <FlowNodeCard {...props} />
      {stat && (
        <div className="absolute -top-3 right-3 flex gap-1 text-[11px] font-medium">
          <span className="rounded-full bg-foreground px-2 py-0.5 text-background">{stat.reached}</span>
          {stat.stuck > 0 && <span className="rounded-full bg-[#FBF0C4] px-2 py-0.5 text-[#6B5200]">{stat.stuck}</span>}
        </div>
      )}
    </div>
  )
}

function FlowNodeCard({ data }: NodeProps<Node<Data>>) {
  const { node, kind, labels } = data
  const handles = (
    <>
      <Handle type="target" position={Position.Left} className="!size-1.5 !border-0 !bg-transparent" />
      {node?.type === "check_follow" || node?.type === "condition" ? (
        <>
          <Handle id="yes" type="source" position={Position.Right} style={{ top: "30%" }} className="!size-1.5 !border-0 !bg-transparent" />
          <Handle id="no" type="source" position={Position.Right} style={{ top: "75%" }} className="!size-1.5 !border-0 !bg-transparent" />
        </>
      ) : (
        <Handle type="source" position={Position.Right} className="!size-1.5 !border-0 !bg-transparent" />
      )}
      <Handle id="tsrc" type="source" position={Position.Top} style={{ left: "70%" }} className="!size-1.5 !border-0 !bg-transparent" />
      <Handle id="ttgt" type="target" position={Position.Top} style={{ left: "30%" }} className="!size-1.5 !border-0 !bg-transparent" />
    </>
  )
  if (kind === "trigger") {
    return (
      <div className={cardBase}>
        {handles}
        <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <Step tone="trigger">
            <ZapIcon aria-hidden />
          </Step>{" "}
          {labels.trigger}
        </div>
        <p className="mt-2 font-medium">{labels.triggerText}</p>
      </div>
    )
  }
  if (kind === "end") {
    return (
      <div className="flex w-[140px] items-center justify-center gap-2 rounded-full bg-card px-4 py-2 text-xs font-medium text-muted-foreground shadow-card">
        {handles}
        <FlagIcon className="size-4" aria-hidden /> {labels.end}
      </div>
    )
  }
  if (!node) return null
  if (node.type === "check_follow") {
    return (
      <div className={`${cardBase} text-center`}>
        {handles}
        <div className="flex items-center justify-center gap-2 font-medium">
          <Step tone="condition">
            <UserCheckIcon aria-hidden />
          </Step>{" "}
          {labels.followCheck}
        </div>
        <div className="mt-3 flex justify-center gap-2 text-xs font-medium">
          <span className="rounded-full bg-[#DDF3E8] px-3 py-1 text-[#0F5C38]">{labels.yes}</span>
          <span className="rounded-full bg-muted px-3 py-1">{labels.no}</span>
        </div>
      </div>
    )
  }
  if (node.type === "condition") {
    const c = node.condition
    const value =
      c.kind === "has_field"
        ? (labels.fields[c.field] ?? c.field)
        : c.kind === "has_tag"
          ? c.tag
          : c.kind === "origin"
            ? c.channels.map((x) => labels.channels[x] ?? x).join(", ")
            : `${c.start}–${c.end}`
    return (
      <div className={cardBase}>
        {handles}
        <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <GitBranchIcon className="size-4" aria-hidden /> {labels.conditionKinds[c.kind] ?? c.kind}
        </div>
        <p className="mt-2 font-medium">{value}</p>
        <div className="mt-3 flex gap-2 text-xs font-medium">
          <span className="rounded-full bg-emerald-100 px-3 py-1 text-emerald-800">{labels.yes}</span>
          <span className="rounded-full bg-muted px-3 py-1">{labels.no}</span>
        </div>
      </div>
    )
  }
  if (node.type === "collect") {
    return (
      <div className={cardBase}>
        {handles}
        <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <Step tone="action">
            <ListChecksIcon aria-hidden />
          </Step>{" "}
          {labels.collect}
        </div>
        <p className="mt-2 line-clamp-3 whitespace-pre-wrap">{node.text}</p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {node.fields.map((f) => (
            <span key={f} className="rounded-full bg-muted px-2.5 py-0.5 text-xs">
              {labels.fields[f] ?? f}
            </span>
          ))}
        </div>
      </div>
    )
  }
  if (node.type === "actions") {
    return (
      <div className={cardBase}>
        {handles}
        <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <Step tone="action">
            <TagIcon aria-hidden />
          </Step>{" "}
          {labels.actions}
        </div>
        <ul className="mt-2 grid gap-1 text-xs">
          {node.items.map((a, i) => (
            <li key={i} className="truncate rounded-full bg-muted px-2.5 py-0.5">
              {labels.actionKinds[a.kind] ?? a.kind}: {a.kind === "add_tag" || a.kind === "remove_tag" ? a.tag : a.kind === "set_field" ? `${a.field} = ${a.value}` : a.stage}
            </li>
          ))}
        </ul>
      </div>
    )
  }
  return (
    <div className={cardBase}>
      {handles}
      <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
        <Step tone="action">
          <MessageCircleIcon aria-hidden />
        </Step>{" "}
        {labels.nodeNames[node.id] ?? node.id}
      </div>
      <p className="mt-2 line-clamp-4 whitespace-pre-wrap">{node.text}</p>
      {node.buttons?.length ? (
        <ul className="mt-3 grid gap-1.5">
          {node.buttons.map((b) => (
            <li key={b.id} className="truncate rounded-full bg-muted px-3 py-1.5 text-center text-xs font-medium">
              {b.title}
            </li>
          ))}
        </ul>
      ) : null}
      {node.handoff ? <p className="mt-2 text-xs text-muted-foreground">{labels.buttonTeam}</p> : null}
    </div>
  )
}

const nodeTypes = { flow: FlowNode }

export function FlowCanvas({ view, labels, height = 520, stats }: { view: FlowView; labels: FlowLabels; height?: number; stats?: Record<string, NodeStat> }) {
  const { nodes, edges } = useMemo(() => {
    const nodes: Node<Data>[] = view.nodes.map((n) => ({
      id: n.id,
      type: "flow",
      position: { x: n.x, y: n.y },
      data: { node: n.node, kind: n.kind, labels, stat: n.kind === "node" ? stats?.[n.id] : undefined },
      draggable: false,
      selectable: false,
      connectable: false,
    }))
    const edges: Edge[] = view.edges.map((e) => {
      const text = e.kind === "yes" ? labels.yes : e.kind === "no" ? labels.no : e.kind === "limit" ? labels.limit : e.label
      return {
        id: e.id,
        source: e.from,
        target: e.to,
        sourceHandle: e.loop ? "tsrc" : e.kind === "yes" || e.kind === "no" ? e.kind : undefined,
        targetHandle: e.loop ? "ttgt" : undefined,
        type: "smoothstep",
        label: e.loop && !text ? labels.loop : text,
        style: {
          strokeWidth: 1.5,
          stroke: e.kind === "yes" ? "#047857" : "#94a3b8",
          strokeDasharray: e.loop || e.kind === "limit" ? "5 4" : undefined,
        },
        labelStyle: { fontSize: 11, fontWeight: 500 },
        labelBgStyle: { fill: "#fff" },
        labelBgBorderRadius: 999,
        labelBgPadding: [8, 3],
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: e.kind === "yes" ? "#047857" : "#94a3b8",
        },
      }
    })
    return { nodes, edges }
  }, [view, labels, stats])

  return (
    <div className="overflow-hidden rounded-2xl bg-muted/60" style={{ height }}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        fitView
        fitViewOptions={{ padding: 0.15, maxZoom: 1 }}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        proOptions={{ hideAttribution: true }}
      >
        <Background gap={22} size={1} color="#d3d3ce" />
      </ReactFlow>
    </div>
  )
}
