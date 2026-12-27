"use client"

import type { ReactNode } from "react"
import { ChevronRight } from "lucide-react"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"

type GroupSectionProps = {
  title: string
  count?: number
  testId: string
  children: ReactNode
}

export function GroupSection({ title, count, testId, children }: GroupSectionProps) {
  return (
    <Collapsible className="border-t border-zinc-700/60 first:border-t-0">
      <CollapsibleTrigger
        data-testid={testId}
        className="group flex w-full items-center gap-1.5 py-1.5 text-sm font-medium text-zinc-300 hover:text-zinc-50"
      >
        <ChevronRight className="h-4 w-4 shrink-0 transition-transform duration-200 group-data-[state=open]:rotate-90" />
        <span>{count === undefined ? title : `${title} (${count})`}</span>
      </CollapsibleTrigger>
      <CollapsibleContent className="pb-2 pl-5 text-sm text-zinc-300">{children}</CollapsibleContent>
    </Collapsible>
  )
}
