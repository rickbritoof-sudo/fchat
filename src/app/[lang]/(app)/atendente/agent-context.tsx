"use client"

import { createContext, useContext, type ReactNode } from "react"

/** The agent being set up on the page: every form and action below works on it. */
const AgentContext = createContext<string>("")

export function AgentProvider({ id, children }: { id: string; children: ReactNode }) {
  return <AgentContext.Provider value={id}>{children}</AgentContext.Provider>
}

export const useAgent = () => useContext(AgentContext)
