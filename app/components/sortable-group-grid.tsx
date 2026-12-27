"use client"

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react"
import {
  DndContext,
  DragOverlay,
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
  verticalListSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"

const CARD_SELECTOR = "[data-dnd-card]"
const NO_DRAG_SELECTOR = "[data-no-dnd]"
const TOUCH_DELAY_MS = 600
const TOUCH_TOLERANCE_PX = 8
const CLICK_GUARD_MS = 400

const NO_SELECT_STYLE: CSSProperties = {
  userSelect: "none",
  WebkitUserSelect: "none",
  WebkitTouchCallout: "none",
}

const canStartPointerDrag = (target: EventTarget | null) => {
  if (!(target instanceof Element)) return false
  return !!target.closest(CARD_SELECTOR) && !target.closest(NO_DRAG_SELECTOR)
}

class GroupMouseSensor extends MouseSensor {
  static activators = [
    {
      eventName: "onMouseDown" as const,
      handler: ({ nativeEvent }: { nativeEvent: MouseEvent }) =>
        nativeEvent.button === 0 && canStartPointerDrag(nativeEvent.target),
    },
  ]
}

class GroupTouchSensor extends TouchSensor {
  static activators = [
    {
      eventName: "onTouchStart" as const,
      handler: ({ nativeEvent }: { nativeEvent: TouchEvent }) =>
        nativeEvent.touches.length === 1 && canStartPointerDrag(nativeEvent.target),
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
  const [charging, setCharging] = useState(false)
  const pressOrigin = useRef<{ x: number; y: number } | null>(null)

  useEffect(() => {
    if (isDragging) setCharging(false)
  }, [isDragging])

  const stopCharging = () => {
    pressOrigin.current = null
    setCharging(false)
  }

  return (
    <div
      ref={setNodeRef}
      data-dnd-card
      data-card-id={id}
      data-dragging={isDragging || undefined}
      {...attributes}
      role="group"
      aria-pressed={undefined}
      {...listeners}
      style={{
        ...NO_SELECT_STYLE,
        transform: CSS.Translate.toString(transform) ?? (charging ? "scale(1.02)" : undefined),
        boxShadow: charging ? "0 0 0 2px rgba(255,255,255,0.7)" : undefined,
        transition: charging
          ? `transform ${TOUCH_DELAY_MS}ms ease-out, box-shadow ${TOUCH_DELAY_MS}ms ease-out`
          : transition,
      }}
      onTouchStartCapture={(e) => {
        if (e.touches.length !== 1 || !canStartPointerDrag(e.target)) return
        pressOrigin.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }
        setCharging(true)
      }}
      onTouchMoveCapture={(e) => {
        const origin = pressOrigin.current
        if (!origin || isDragging) return
        const touch = e.touches[0]
        if (Math.hypot(touch.clientX - origin.x, touch.clientY - origin.y) > TOUCH_TOLERANCE_PX) stopCharging()
      }}
      onTouchEndCapture={stopCharging}
      onTouchCancelCapture={stopCharging}
      onContextMenu={(e) => {
        if (charging || isDragging) e.preventDefault()
      }}
      className={[
        "relative min-w-0 touch-manipulation rounded-lg outline-none cursor-grab",
        "focus-visible:ring-2 focus-visible:ring-zinc-400",
        isDragging ? "opacity-25" : "",
        dimmed ? "opacity-40 brightness-50" : "",
      ].join(" ")}
    >
      {children}
    </div>
  )
}

type SortableGroupGridProps<T extends { id: number }> = {
  items: T[]
  onReorder: (ids: number[]) => void
  onDragActiveChange?: (active: boolean) => void
  renderItem: (item: T, overlay: boolean) => ReactNode
}

export function SortableGroupGrid<T extends { id: number }>({ items, onReorder, onDragActiveChange, renderItem }: SortableGroupGridProps<T>) {
  const [activeId, setActiveId] = useState<number | null>(null)
  const [multiColumn, setMultiColumn] = useState(false)
  const guard = useRef<{ id: number; until: number } | null>(null)

  const sensors = useSensors(
    useSensor(GroupMouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(GroupTouchSensor, { activationConstraint: { delay: TOUCH_DELAY_MS, tolerance: TOUCH_TOLERANCE_PX } }),
    useSensor(GroupKeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  useEffect(() => {
    const query = window.matchMedia("(min-width: 768px)")
    const sync = () => setMultiColumn(query.matches)
    sync()
    query.addEventListener("change", sync)
    return () => query.removeEventListener("change", sync)
  }, [])

  useEffect(() => {
    const swallow = (e: MouseEvent) => {
      const current = guard.current
      if (!current) return
      guard.current = null
      if (Date.now() > current.until || !(e.target instanceof Element)) return
      const card = e.target.closest(CARD_SELECTOR)
      if (card?.getAttribute("data-card-id") === String(current.id)) {
        e.preventDefault()
        e.stopPropagation()
      }
    }
    const release = () => {
      guard.current = null
    }
    document.addEventListener("click", swallow, true)
    document.addEventListener("pointerdown", release, true)
    document.addEventListener("keydown", release, true)
    return () => {
      document.removeEventListener("click", swallow, true)
      document.removeEventListener("pointerdown", release, true)
      document.removeEventListener("keydown", release, true)
    }
  }, [])

  const finish = () => {
    if (activeId !== null) guard.current = { id: activeId, until: Date.now() + CLICK_GUARD_MS }
    setActiveId(null)
    onDragActiveChange?.(false)
  }

  const handleDragStart = (event: DragStartEvent) => {
    setActiveId(Number(event.active.id))
    onDragActiveChange?.(true)
    navigator.vibrate?.(40)
  }

  const handleDragEnd = (event: DragEndEvent) => {
    finish()
    const { active, over } = event
    if (!over || active.id === over.id) return
    const from = items.findIndex((i) => i.id === active.id)
    const to = items.findIndex((i) => i.id === over.id)
    if (from < 0 || to < 0) return
    onReorder(arrayMove(items, from, to).map((i) => i.id))
  }

  const activeItem = activeId === null ? null : items.find((i) => i.id === activeId)

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      autoScroll={{ threshold: { x: 0.1, y: 0.12 }, acceleration: 4, interval: 10 }}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={finish}
    >
      <SortableContext items={items.map((i) => i.id)} strategy={multiColumn ? rectSortingStrategy : verticalListSortingStrategy}>
        <div className="grid grid-cols-1 items-start gap-3 md:grid-cols-2 lg:grid-cols-3">
          {items.map((item) => (
            <SortableItem key={item.id} id={item.id} dimmed={activeId !== null && activeId !== item.id}>
              {renderItem(item, false)}
            </SortableItem>
          ))}
        </div>
      </SortableContext>
      <DragOverlay adjustScale={false} style={{ pointerEvents: "none" }}>
        {activeItem ? (
          <div
            style={NO_SELECT_STYLE}
            className="pointer-events-none min-w-0 cursor-grabbing scale-[1.03] rounded-lg shadow-2xl shadow-black/60 ring-2 ring-white"
          >
            {renderItem(activeItem, true)}
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  )
}
