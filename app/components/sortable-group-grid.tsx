"use client"

import { useEffect, useRef, useState, type ReactNode } from "react"
import {
  DndContext,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core"
import {
  SortableContext,
  arrayMove,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"

const CARD_SELECTOR = "[data-dnd-card]"
const INTERACTIVE_SELECTOR = "button, a, input, select, textarea, label, [role='button'], [data-no-dnd]"
const CLICK_GUARD_MS = 400

const canStartPointerDrag = (target: EventTarget | null) => {
  if (!(target instanceof Element)) return false
  return !!target.closest(CARD_SELECTOR) && !target.closest(INTERACTIVE_SELECTOR)
}

class GroupMouseSensor extends MouseSensor {
  static activators = [
    {
      eventName: "onMouseDown" as const,
      handler: ({ nativeEvent }: { nativeEvent: MouseEvent }) => canStartPointerDrag(nativeEvent.target),
    },
  ]
}

class GroupTouchSensor extends TouchSensor {
  static activators = [
    {
      eventName: "onTouchStart" as const,
      handler: ({ nativeEvent }: { nativeEvent: TouchEvent }) => canStartPointerDrag(nativeEvent.target),
    },
  ]
}

class GroupKeyboardSensor extends KeyboardSensor {
  static activators = [
    {
      eventName: "onKeyDown" as const,
      handler: ((event, { onActivation }) => {
        const { code, target } = event.nativeEvent
        if (code !== "Space" && code !== "Enter") return false
        if (!(target instanceof Element) || !target.hasAttribute("data-dnd-card")) return false
        event.preventDefault()
        onActivation?.({ event: event.nativeEvent })
        return true
      }) as (typeof KeyboardSensor.activators)[number]["handler"],
    },
  ]
}

type SortableItemProps = {
  id: number
  dimmed: boolean
  children: ReactNode
}

function SortableItem({ id, dimmed, children }: SortableItemProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id })
  const pressing = useRef(false)

  return (
    <div
      ref={setNodeRef}
      data-dnd-card
      {...attributes}
      role="group"
      {...listeners}
      style={{
        transform: transform ? `${CSS.Translate.toString(transform)}${isDragging ? " scale(1.03)" : ""}` : undefined,
        transition,
      }}
      onTouchStartCapture={() => {
        pressing.current = true
      }}
      onTouchEndCapture={() => {
        pressing.current = false
      }}
      onTouchCancelCapture={() => {
        pressing.current = false
      }}
      onContextMenu={(e) => {
        if (pressing.current) e.preventDefault()
      }}
      className={[
        "relative flex flex-col select-none touch-manipulation [-webkit-touch-callout:none] rounded-lg outline-none",
        "focus-visible:ring-2 focus-visible:ring-zinc-400 cursor-grab transition-[opacity,filter] duration-200",
        isDragging ? "z-50 cursor-grabbing shadow-2xl shadow-black/60 ring-2 ring-white" : "",
        dimmed ? "opacity-40 brightness-50" : "",
      ].join(" ")}
    >
      {children}
    </div>
  )
}

type SortableGroupGridProps<T extends { id: number }> = {
  items: T[]
  onReorder: (next: T[]) => void
  renderItem: (item: T) => ReactNode
}

export function SortableGroupGrid<T extends { id: number }>({ items, onReorder, renderItem }: SortableGroupGridProps<T>) {
  const [activeId, setActiveId] = useState<number | null>(null)
  const suppressClicksUntil = useRef(0)

  const sensors = useSensors(
    useSensor(GroupMouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(GroupTouchSensor, { activationConstraint: { delay: 600, tolerance: 8 } }),
    useSensor(GroupKeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  useEffect(() => {
    const swallow = (e: MouseEvent) => {
      if (Date.now() < suppressClicksUntil.current) {
        e.preventDefault()
        e.stopPropagation()
      }
    }
    window.addEventListener("click", swallow, true)
    return () => window.removeEventListener("click", swallow, true)
  }, [])

  const finish = () => {
    suppressClicksUntil.current = Date.now() + CLICK_GUARD_MS
    setActiveId(null)
  }

  const handleDragStart = (event: DragStartEvent) => {
    setActiveId(Number(event.active.id))
    navigator.vibrate?.(40)
  }

  const handleDragEnd = (event: DragEndEvent) => {
    finish()
    const { active, over } = event
    if (!over || active.id === over.id) return
    const from = items.findIndex((i) => i.id === active.id)
    const to = items.findIndex((i) => i.id === over.id)
    if (from < 0 || to < 0) return
    onReorder(arrayMove(items, from, to))
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={finish}
    >
      <SortableContext items={items.map((i) => i.id)} strategy={rectSortingStrategy}>
        <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
          {items.map((item) => (
            <SortableItem key={item.id} id={item.id} dimmed={activeId !== null && activeId !== item.id}>
              {renderItem(item)}
            </SortableItem>
          ))}
        </div>
      </SortableContext>
    </DndContext>
  )
}
