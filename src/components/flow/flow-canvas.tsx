"use client"

// Read-only canvas of an automation: trigger → steps → branches. The editor of the next
// steps will reuse it. Colors come from the app tokens, so it follows the visual identity.

import "@xyflow/react/dist/style.css"
import { Background, Handle, Position, ReactFlow, MarkerType, type Edge, type Node, type NodeProps } from "@xyflow/react"
import { useMemo } from "react"
import { FlagIcon, MessageCircleIcon, ListChecksIcon, UserCheckIcon, ZapIcon } from "lucide-react"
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
}

type Data = { node: GraphNode | null; kind: "trigger" | "end" | "node"; labels: FlowLabels }

const cardBase = "w-[260px] rounded-md bg-card p-4 text-sm shadow-card ring-1 ring-black/5"

function FlowNode({ data }: NodeProps<Node<Data>>) {
  const { node, kind, labels } = data
  const handles = (
    <>
      <Handle type="target" position={Position.Left} className="!size-1.5 !border-0 !bg-transparent" />
      {node?.type === "check_follow" ? (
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
      <div className={`${cardBase} bg-foreground text-background`}>
        {handles}
        <div className="flex items-center gap-2 text-xs font-medium opacity-70">
          <ZapIcon className="size-4" aria-hidden /> {labels.trigger}
        </div>
        <p className="mt-2 font-medium">{labels.triggerText}</p>
      </div>
    )
  }
  if (kind === "end") {
    return (
      <div className="flex w-[140px] items-center justify-center gap-2 rounded-full bg-card px-4 py-2 text-xs font-medium text-muted-foreground shadow-card ring-1 ring-black/5">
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
          <UserCheckIcon className="size-4" aria-hidden /> {labels.followCheck}
        </div>
        <div className="mt-3 flex justify-center gap-2 text-xs font-medium">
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
          <ListChecksIcon className="size-4" aria-hidden /> {labels.collect}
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
  return (
    <div className={cardBase}>
      {handles}
      <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
        <MessageCircleIcon className="size-4" aria-hidden /> {labels.nodeNames[node.id] ?? node.id}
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

export function FlowCanvas({ view, labels, height = 520 }: { view: FlowView; labels: FlowLabels; height?: number }) {
  const { nodes, edges } = useMemo(() => {
    const nodes: Node<Data>[] = view.nodes.map((n) => ({
      id: n.id,
      type: "flow",
      position: { x: n.x, y: n.y },
      data: { node: n.node, kind: n.kind, labels },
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
        style: { strokeWidth: 1.5, stroke: e.kind === "yes" ? "#047857" : "#94a3b8", strokeDasharray: e.loop || e.kind === "limit" ? "5 4" : undefined },
        labelStyle: { fontSize: 11, fontWeight: 500 },
        labelBgStyle: { fill: "#fff" },
        labelBgBorderRadius: 999,
        labelBgPadding: [8, 3],
        markerEnd: { type: MarkerType.ArrowClosed, color: e.kind === "yes" ? "#047857" : "#94a3b8" },
      }
    })
    return { nodes, edges }
  }, [view, labels])

  return (
    <div className="overflow-hidden rounded-lg bg-muted/60" style={{ height }}>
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
        <Background gap={22} size={1} color="#cbd5e1" />
      </ReactFlow>
    </div>
  )
}
