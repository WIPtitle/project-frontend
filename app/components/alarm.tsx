"use client"

import { useState, useEffect, useCallback, useRef } from "react"
import { Card, CardFooter } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Checkbox } from "@/components/ui/checkbox"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { ChevronRight, GripVertical, Pencil, Trash2 } from "lucide-react"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { SortableGroupGrid } from "@/app/components/sortable-group-grid"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import {
  getDeviceGroupStatusStream,
  getDeviceGroups,
  createDeviceGroup,
  updateDeviceGroup,
  deleteDeviceGroup,
  getAllSensors,
  getAllRtspCameras,
  getDeviceGroupSensors,
  updateDeviceGroupSensors,
  getDeviceGroupCameras,
  updateDeviceGroupCameras,
  startListening,
  stopListening,
  reorderDeviceGroups,
} from "@/lib/api"
import {
  type DeviceGroup,
  type Sensor,
  type DeviceGroupSensor,
  type HighSensor,
  type RTSPCamera,
  Permission,
  DeviceGroupStatus,
  SensorsHighError,
} from "@/types"

const REORDER_TIMEOUT_MS = 10000

const statusMapping: Record<DeviceGroupStatus, string> = {
  [DeviceGroupStatus.LISTENING]: "Active",
  [DeviceGroupStatus.IDLE]: "Inactive",
  [DeviceGroupStatus.ALARM]: "Alarm Triggered",
  [DeviceGroupStatus.WAITING_TO_START_LISTENING]: "Activating",
}

type AlarmProps = {
  permissions: Permission[]
}

type DeviceGroupInputDto = DeviceGroup & {
  id?: number
}

export const getAvailableSensors = (sensors: Sensor[], groupId: number | null): Sensor[] => {
  return sensors.filter((sensor) => sensor)
}

export default function Alarm({ permissions }: AlarmProps) {
  const [deviceGroups, setDeviceGroups] = useState<DeviceGroup[] | null>(null)
  const [allSensors, setAllSensors] = useState<Sensor[]>([])
  const [allDetectionCameras, setAllDetectionCameras] = useState<RTSPCamera[]>([])
  const [isDialogOpen, setIsDialogOpen] = useState(false)
  const [editingGroup, setEditingGroup] = useState<DeviceGroupInputDto | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [groupSensors, setGroupSensors] = useState<{ [key: number]: DeviceGroupSensor[] }>({})
  const [groupCameras, setGroupCameras] = useState<{ [key: number]: RTSPCamera[] }>({})
  const [selectedSensors, setSelectedSensors] = useState<DeviceGroupSensor[]>([])
  const [selectedCameraIps, setSelectedCameraIps] = useState<string[]>([])
  const [isActivating, setIsActivating] = useState<{ [key: number]: boolean }>({})
  const [isDeactivating, setIsDeactivating] = useState<{ [key: number]: boolean }>({})
  const [pin, setPin] = useState<string>("")
  const [isPinDialogOpen, setIsPinDialogOpen] = useState(false)
  const [selectedGroupId, setSelectedGroupId] = useState<number | null>(null)
  const [groupError, setGroupError] = useState<string | null>(null)
  const [streamErrors, setStreamErrors] = useState<{ [key: number]: number }>({})
  const [expandedGroups, setExpandedGroups] = useState<{ [key: number]: boolean }>({})
  const [blockedSensors, setBlockedSensors] = useState<HighSensor[] | null>(null)

  const desiredOrder = useRef<number[] | null>(null)
  const confirmedOrder = useRef<number[]>([])
  const reorderInFlight = useRef(false)
  const eventSources = useRef<{ [key: number]: EventSource }>({})
  const reconnectTimeouts = useRef<{ [key: number]: NodeJS.Timeout }>({})
  const streamErrorsRef = useRef<{ [key: number]: number }>({})

  const groupKeys = deviceGroups?.map(g => g.id).sort((a, b) => a - b).join(',') ?? ''
  useEffect(() => { streamErrorsRef.current = streamErrors; })

  useEffect(() => {
    // Close event sources for removed groups
    for (const id in eventSources.current) {
      if (!deviceGroups?.some((group) => group.id === Number.parseInt(id))) {
        eventSources.current[id].close()
        delete eventSources.current[id]

        // Clear any pending reconnect timeouts
        if (reconnectTimeouts.current[id]) {
          clearTimeout(reconnectTimeouts.current[id])
          delete reconnectTimeouts.current[id]
        }
      }
    }

    // Start event sources for new groups
    for (const group of deviceGroups || []) {
      if (!eventSources.current[group.id]) {
        const createEventSource = () => {
          const stream = getDeviceGroupStatusStream(group.id)
          eventSources.current[group.id] = stream

          stream.onmessage = (event) => {
            const status = event.data
            setDeviceGroups(
              (prevGroups) => prevGroups?.map((g) => (g.id === group.id ? { ...g, status: status } : g)) || [],
            )
            // Reset error count on successful message
            setStreamErrors((prev) => ({ ...prev, [group.id]: 0 }))
          }

          stream.onerror = (error) => {
            console.error(`Error in device group stream for ID ${group.id}:`, error)

            // Increment error count
            setStreamErrors((prev) => {
              const errorCount = (prev[group.id] || 0) + 1

              // If too many errors, show a warning
              if (errorCount > 3) {
                console.warn(`Device group ${group.id} stream has failed ${errorCount} times`)
              }

              return { ...prev, [group.id]: errorCount }
            })

            // EventSource will auto-reconnect, but we can add custom logic
            // For example, if too many failures, we might want to stop trying
            if ((streamErrorsRef.current[group.id] || 0) > 10) {
              console.error(`Too many failures for device group ${group.id}, stopping reconnection attempts`)
              stream.close()
              delete eventSources.current[group.id]

              // Try to reconnect after a longer delay
              reconnectTimeouts.current[group.id] = setTimeout(() => {
                console.log(`Attempting to reconnect device group ${group.id} stream`)
                setStreamErrors((prev) => ({ ...prev, [group.id]: 0 }))
                createEventSource()
              }, 30000) // Wait 30 seconds before trying again
            }
          }

          stream.onopen = () => {
            console.log(`Connected to device group stream for ID ${group.id}`)
            // Reset error count on successful connection
            setStreamErrors((prev) => ({ ...prev, [group.id]: 0 }))
          }
        }

        createEventSource()
      }
    }

    return () => {
      // Cleanup all reconnect timeouts on unmount
      for (const timeout of Object.values(reconnectTimeouts.current)) {
        clearTimeout(timeout)
      }
    }
  }, [groupKeys])

  useEffect(() => {
    const fetchData = async () => {
      setIsLoading(true)
      try {
        const groups = await getDeviceGroups()
        confirmedOrder.current = groups.map((g) => g.id)
        setDeviceGroups(groups)

        // Fetch sensors and cameras for each group
        const sensorsPromises = groups.map((group) => getDeviceGroupSensors(group.id))
        const camerasPromises = groups.map((group) => getDeviceGroupCameras(group.id))

        const [groupSensorsData, groupCamerasData] = await Promise.all([
          Promise.all(sensorsPromises),
          Promise.all(camerasPromises),
        ])

        const newGroupSensors: { [key: number]: DeviceGroupSensor[] } = {}
        const newGroupCameras: { [key: number]: RTSPCamera[] } = {}

        groups.forEach((group, index) => {
          newGroupSensors[group.id] = groupSensorsData[index]
          newGroupCameras[group.id] = groupCamerasData[index]
        })

        setGroupSensors(newGroupSensors)
        setGroupCameras(newGroupCameras)
      } catch (error) {
        console.error("Failed to fetch data:", error)
        setErrorMessage("Failed to fetch device groups and devices. Please try again later.")
        setDeviceGroups([])
      } finally {
        setIsLoading(false)
      }
    }
    fetchData()
  }, [])

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      // Close all event sources when component unmounts
      for (const source of Object.values(eventSources.current)) {
        source.close()
      }
      // Clear all timeouts
      for (const timeout of Object.values(reconnectTimeouts.current)) {
        clearTimeout(timeout)
      }
    }
  }, [])

  const fetchAllDevices = async () => {
    try {
      const [sensors, cameras] = await Promise.all([getAllSensors(), getAllRtspCameras()])
      setAllSensors(sensors)
      // Only show cameras that are always_recording AND have detection enabled
      setAllDetectionCameras(cameras.filter((c) => c.always_recording && c.detection_mode !== null))
    } catch (error) {
      console.error("Failed to fetch devices:", error)
      setErrorMessage("Failed to fetch devices. Please try again.")
    }
  }

  const handleDelete = async (id: number) => {
    try {
      await deleteDeviceGroup(id)
      setDeviceGroups((prevGroups) => prevGroups?.filter((group) => group.id !== id) || [])
      setGroupSensors((prev) => {
        const newGroupSensors = { ...prev }
        delete newGroupSensors[id]
        return newGroupSensors
      })
      setGroupCameras((prev) => {
        const newGroupCameras = { ...prev }
        delete newGroupCameras[id]
        return newGroupCameras
      })
    } catch (error) {
      setErrorMessage("Failed to delete device group")
    }
  }

  const handleAddGroup = async () => {
    await fetchAllDevices()
    setEditingGroup({ id: 0, name: "", wait_to_start_alarm: 0, wait_to_fire_alarm: 0, status: DeviceGroupStatus.IDLE })
    setSelectedSensors([])
    setSelectedCameraIps([])
    setIsDialogOpen(true)
  }

  const handleEditGroup = async (group: DeviceGroup) => {
    await fetchAllDevices()
    setEditingGroup({
      ...group,
    })
    setSelectedSensors(groupSensors[group.id] || [])
    setSelectedCameraIps((groupCameras[group.id] || []).map((c) => c.ip))
    setIsDialogOpen(true)
  }

  const handleSaveGroup = async (updatedGroup: DeviceGroupInputDto) => {
    try {
      if (editingGroup) {
        const existingGroup = deviceGroups?.find((g) => g.id === editingGroup.id)
        if (existingGroup) {
          const updatedGroupResponse = await updateDeviceGroup(existingGroup.id, {
            ...existingGroup,
            ...updatedGroup,
          })
          setDeviceGroups(
            (prevGroups) =>
              prevGroups?.map((group) => (group.id === updatedGroupResponse.id ? updatedGroupResponse : group)) || [],
          )

          const [updatedSensors, updatedCameras] = await Promise.all([
            updateDeviceGroupSensors(
              existingGroup.id,
              selectedSensors.map((s) => ({ sensor_id: s.id, check_on_activation: s.check_on_activation })),
            ),
            updateDeviceGroupCameras(existingGroup.id, selectedCameraIps),
          ])

          setGroupSensors((prev) => ({ ...prev, [existingGroup.id]: updatedSensors }))
          setGroupCameras((prev) => ({ ...prev, [existingGroup.id]: updatedCameras }))
        } else {
          const newGroup = await createDeviceGroup(updatedGroup)
          setDeviceGroups((prevGroups) => [...(prevGroups || []), newGroup])

          const [newSensors, newCameras] = await Promise.all([
            updateDeviceGroupSensors(
              newGroup.id,
              selectedSensors.map((s) => ({ sensor_id: s.id, check_on_activation: s.check_on_activation })),
            ),
            updateDeviceGroupCameras(newGroup.id, selectedCameraIps),
          ])

          setGroupSensors((prev) => ({ ...prev, [newGroup.id]: newSensors }))
          setGroupCameras((prev) => ({ ...prev, [newGroup.id]: newCameras }))
        }
      }
      setIsDialogOpen(false)
    } catch (error) {
      setErrorMessage("Failed to save device group")
    }
  }

  const permuteByIds = (groups: DeviceGroup[], ids: number[]) => {
    const rank = new Map(ids.map((id, index) => [id, index]))
    return [...groups].sort((a, b) => (rank.get(a.id) ?? ids.length) - (rank.get(b.id) ?? ids.length))
  }

  const flushReorder = async () => {
    if (reorderInFlight.current) return
    reorderInFlight.current = true
    try {
      while (desiredOrder.current && desiredOrder.current.join() !== confirmedOrder.current.join()) {
        const sent = desiredOrder.current
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), REORDER_TIMEOUT_MS)
        try {
          await reorderDeviceGroups(sent, controller.signal)
          confirmedOrder.current = sent
        } catch (error) {
          const restored = confirmedOrder.current
          desiredOrder.current = restored
          setDeviceGroups((prev) => (prev ? permuteByIds(prev, restored) : prev))
          setErrorMessage(
            error instanceof DOMException && error.name === "AbortError"
              ? "Reorder request timed out"
              : error instanceof Error
                ? error.message
                : "Failed to reorder device groups",
          )
        } finally {
          clearTimeout(timer)
        }
      }
    } finally {
      reorderInFlight.current = false
    }
  }

  const handleReorder = (ids: number[]) => {
    desiredOrder.current = ids
    setDeviceGroups((prev) => (prev ? permuteByIds(prev, ids) : prev))
    void flushReorder()
  }

  const getStatusColor = (status: DeviceGroupStatus) => {
    switch (status) {
      case DeviceGroupStatus.LISTENING:
        return "text-green-500"
      case DeviceGroupStatus.IDLE:
        return "text-grey-500"
      case DeviceGroupStatus.ALARM:
        return "text-red-400"
      case DeviceGroupStatus.WAITING_TO_START_LISTENING:
        return "text-yellow-500"
      default:
        return "text-zinc-300"
    }
  }

  const handleActivateAlarm = useCallback(
    async (groupId: number) => {
      setIsActivating((prev) => ({ ...prev, [groupId]: true }))
      try {
        await startListening(groupId, pin)
      } catch (error) {
        if (error instanceof SensorsHighError) {
          setBlockedSensors(error.sensors)
        } else {
          setErrorMessage("Failed to activate alarm")
        }
      } finally {
        setIsActivating((prev) => ({ ...prev, [groupId]: false }))
      }
    },
    [pin],
  )

  const handleDeactivateAlarm = useCallback(
    async (groupId: number) => {
      setIsDeactivating((prev) => ({ ...prev, [groupId]: true }))
      try {
        await stopListening(groupId, pin)
      } catch (error) {
        setErrorMessage("Failed to deactivate alarm")
      } finally {
        setIsDeactivating((prev) => ({ ...prev, [groupId]: false }))
      }
    },
    [pin],
  )

  return (
    <div className="p-6">
      <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center mb-6">
        <h1 className="text-3xl font-bold text-zinc-50 mb-2 sm:mb-0">Alarm dashboard</h1>
        <Dialog
          open={isDialogOpen}
          onOpenChange={(open) => {
            setIsDialogOpen(open)
            if (!open) setGroupError(null)
          }}
        >
          <DialogTrigger asChild>
            {permissions.includes(Permission.MODIFY_DEVICES) && (
              <Button
                variant="outline"
                className="w-full sm:w-auto bg-zinc-700 text-zinc-50 hover:bg-zinc-600"
                onClick={handleAddGroup}
              >
                Add group
              </Button>
            )}
          </DialogTrigger>
          <DialogContent className="bg-zinc-800 text-zinc-50">
            <DialogHeader>
              <DialogTitle>{editingGroup?.id ? "Edit group" : "Add group"}</DialogTitle>
            </DialogHeader>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                if (editingGroup) {
                  if (selectedSensors.length === 0 && selectedCameraIps.length === 0) {
                    setGroupError("Please set at least one sensor or detection camera")
                  } else {
                    setGroupError(null)
                    const groupToSave = selectedSensors.length === 0
                      ? { ...editingGroup, wait_to_fire_alarm: 0 }
                      : editingGroup
                    handleSaveGroup(groupToSave)
                  }
                }
              }}
            >
              <div className="space-y-4">
                <Input
                  placeholder="Group name"
                  value={editingGroup?.name || ""}
                  onChange={(e) => setEditingGroup((prev) => (prev ? { ...prev, name: e.target.value } : null))}
                  className="bg-zinc-700 text-zinc-50 border-zinc-600"
                />
                <Input
                  type="number"
                  placeholder="Wait to start alarm (seconds, max 120)"
                  value={editingGroup?.wait_to_start_alarm || ""}
                  min="0"
                  max="120"
                  onChange={(e) => {
                    const value = Number.parseInt(e.target.value)
                    if (value > 120) return
                    setEditingGroup((prev) =>
                      prev ? { ...prev, wait_to_start_alarm: value } : null,
                    )
                  }}
                  className="bg-zinc-700 text-zinc-50 border-zinc-600"
                />
                {selectedSensors.length > 0 && (
                  <Input
                    type="number"
                    placeholder="Wait to fire alarm (seconds, max 120)"
                    value={editingGroup?.wait_to_fire_alarm || ""}
                    min="0"
                    max="120"
                    onChange={(e) => {
                      const value = Number.parseInt(e.target.value)
                      if (value > 120) return
                      setEditingGroup((prev) =>
                        prev ? { ...prev, wait_to_fire_alarm: value } : null,
                      )
                    }}
                    className="bg-zinc-700 text-zinc-50 border-zinc-600"
                  />
                )}
                {groupError && <p className="text-red-500 text-sm mt-2">{groupError}</p>}
                <div>
                  <h3 className="mb-2 font-semibold text-zinc-300">Sensors</h3>
                  {getAvailableSensors(allSensors, editingGroup?.id ?? null).map((sensor) => {
                    const selected = selectedSensors.find((s) => s.id === sensor.id)
                    return (
                      <div key={sensor.id} className="mb-2">
                        <div className="flex items-center space-x-2">
                          <Checkbox
                            id={`sensor-${sensor.id}`}
                            checked={!!selected}
                            onCheckedChange={(checked) => {
                              setSelectedSensors((prev) => {
                                if (!checked) return prev.filter((s) => s.id !== sensor.id)
                                const storedCoa =
                                  groupSensors[editingGroup?.id ?? -1]?.find((s) => s.id === sensor.id)
                                    ?.check_on_activation ?? false
                                return [...prev, { ...sensor, check_on_activation: storedCoa }]
                              })
                            }}
                            className="border-zinc-500"
                          />
                          <label htmlFor={`sensor-${sensor.id}`} className="text-zinc-300">
                            {sensor.name}
                          </label>
                        </div>
                        {selected && (
                          <div className="flex items-center space-x-2 pl-6 mt-1">
                            <Checkbox
                              id={`sensor-coa-${sensor.id}`}
                              checked={selected.check_on_activation}
                              onCheckedChange={(checked) => {
                                setSelectedSensors((prev) =>
                                  prev.map((s) =>
                                    s.id === sensor.id ? { ...s, check_on_activation: checked === true } : s,
                                  ),
                                )
                              }}
                              className="border-zinc-500"
                            />
                            <label htmlFor={`sensor-coa-${sensor.id}`} className="text-zinc-400 text-sm">
                              Check on activation
                            </label>
                          </div>
                        )}
                      </div>
                    )
                  })}
                  {getAvailableSensors(allSensors, editingGroup?.id ?? null).length === 0 && (
                    <p className="text-zinc-400">No sensors available</p>
                  )}
                </div>
                <div>
                  <h3 className="mb-2 font-semibold text-zinc-300">Motion detection cameras</h3>
                  {allDetectionCameras.map((camera) => (
                    <div key={camera.ip} className="flex items-center space-x-2">
                      <Checkbox
                        id={`camera-${camera.ip}`}
                        checked={selectedCameraIps.includes(camera.ip)}
                        onCheckedChange={(checked) => {
                          setSelectedCameraIps((prev) =>
                            checked
                              ? [...prev, camera.ip]
                              : prev.filter((ip) => ip !== camera.ip),
                          )
                        }}
                        className="border-zinc-500"
                      />
                      <label htmlFor={`camera-${camera.ip}`} className="text-zinc-300">
                        {camera.name} <span className="text-zinc-500 text-sm">({camera.detection_mode})</span>
                      </label>
                    </div>
                  ))}
                  {allDetectionCameras.length === 0 && (
                    <p className="text-zinc-400">No detection cameras available</p>
                  )}
                </div>
                <Button type="submit" className="w-full bg-zinc-700 text-zinc-50 hover:bg-zinc-600">
                  {editingGroup?.id ? "Update" : "Create"}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      </div>
      {isLoading ? (
        <p>Loading device groups...</p>
      ) : deviceGroups === null || deviceGroups.length === 0 ? (
        <p>No device groups found.</p>
      ) : (
        <SortableGroupGrid
          items={deviceGroups}
          onReorder={handleReorder}
          renderItem={(group, overlay) => {
            const sensorCount = groupSensors[group.id]?.length
            const cameraCount = groupCameras[group.id]?.length ?? 0
            const summary = [
              sensorCount === undefined ? null : `${sensorCount} ${sensorCount === 1 ? "sensor" : "sensors"}`,
              cameraCount > 0 ? `${cameraCount} ${cameraCount === 1 ? "camera" : "cameras"}` : null,
            ]
              .filter(Boolean)
              .join(" · ")
            const idle = group.status === DeviceGroupStatus.IDLE
            const testId = (name: string) => (overlay ? undefined : `group-${name}-${group.id}`)
            return (
              <Card
                data-testid={overlay ? `group-card-overlay-${group.id}` : `group-card-${group.id}`}
                className="bg-zinc-800 border-zinc-700 w-full min-w-0"
              >
                <Collapsible
                  open={!!expandedGroups[group.id]}
                  onOpenChange={(open) => setExpandedGroups((prev) => ({ ...prev, [group.id]: open }))}
                >
                  <div className="flex flex-wrap items-start gap-x-2 gap-y-1 px-3 pt-3">
                    <div className="flex min-w-0 grow items-start gap-2">
                      <GripVertical
                        data-testid={testId("grip")}
                        className="mt-0.5 h-4 w-4 shrink-0 text-zinc-500"
                        aria-hidden="true"
                      />
                      <h3
                        title={group.name}
                        data-testid={testId("title")}
                        className="min-w-0 break-words text-lg font-semibold leading-snug text-zinc-50 line-clamp-2"
                      >
                        {group.name}
                      </h3>
                    </div>
                    <div className="ml-auto flex shrink-0 items-center gap-1 whitespace-nowrap">
                      {streamErrors[group.id] > 3 && (
                        <span className="text-xs text-yellow-500" title="Connection issues detected">
                          ⚠️
                        </span>
                      )}
                      <span
                        className={`${getStatusColor(group.status)} rounded-full border border-current px-2 py-0.5 text-sm font-semibold`}
                      >
                        {statusMapping[group.status]}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 px-3 pt-1">
                    <CollapsibleTrigger
                      data-testid={testId("details")}
                      className="group flex h-9 min-w-0 flex-1 items-center gap-1.5 text-sm font-medium text-zinc-300 hover:text-zinc-50"
                    >
                      <ChevronRight className="h-4 w-4 shrink-0 transition-transform duration-200 group-data-[state=open]:rotate-90" />
                      <span className="shrink-0">Details</span>
                      {summary && <span className="min-w-0 truncate text-xs font-normal text-zinc-400">{summary}</span>}
                    </CollapsibleTrigger>
                    {permissions.includes(Permission.MODIFY_DEVICES) && (
                      <>
                        <Button
                          data-no-dnd
                          data-testid={testId("edit")}
                          variant="outline"
                          size="icon"
                          aria-label="Edit"
                          title="Edit"
                          className="h-9 w-9 shrink-0 bg-zinc-700 text-zinc-50 hover:bg-zinc-600"
                          onClick={() => handleEditGroup(group)}
                          disabled={!idle}
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                        <AlertDialog>
                          <AlertDialogTrigger asChild>
                            <Button
                              data-no-dnd
                              data-testid={testId("delete")}
                              variant="destructive"
                              size="icon"
                              aria-label="Delete"
                              title="Delete"
                              className="h-9 w-9 shrink-0 bg-red-900 hover:bg-red-800"
                              disabled={!idle}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </AlertDialogTrigger>
                          <AlertDialogContent className="bg-zinc-800 text-zinc-50">
                            <AlertDialogHeader>
                              <AlertDialogTitle>Are you sure?</AlertDialogTitle>
                              <AlertDialogDescription>
                                This action cannot be undone. This will permanently delete the device group.
                              </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                              <AlertDialogCancel className="bg-zinc-700 text-zinc-50 hover:bg-zinc-600">
                                Cancel
                              </AlertDialogCancel>
                              <AlertDialogAction
                                onClick={() => handleDelete(group.id)}
                                className="bg-red-900 hover:bg-red-800 text-white"
                              >
                                Delete
                              </AlertDialogAction>
                            </AlertDialogFooter>
                          </AlertDialogContent>
                        </AlertDialog>
                      </>
                    )}
                  </div>
                  <CollapsibleContent className="space-y-2 px-3 pb-1 pt-1 text-sm text-zinc-300">
                    <div>
                      <h4 className="text-xs font-semibold uppercase tracking-wide text-zinc-400">Timings</h4>
                      <p>Wait to start alarm: {group.wait_to_start_alarm}s</p>
                      {sensorCount > 0 && <p>Wait to fire alarm: {group.wait_to_fire_alarm}s</p>}
                    </div>
                    <div>
                      <h4 className="text-xs font-semibold uppercase tracking-wide text-zinc-400">Sensors</h4>
                      <ul className="list-disc pl-5">
                        {groupSensors[group.id]?.map((sensor) => (
                          <li key={sensor.id} className="break-words">
                            {sensor.name}
                          </li>
                        ))}
                      </ul>
                      {sensorCount === 0 && <p className="text-zinc-400">No sensors</p>}
                    </div>
                    {cameraCount > 0 && (
                      <div>
                        <h4 className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
                          Detection cameras
                        </h4>
                        <ul className="list-disc pl-5">
                          {groupCameras[group.id].map((camera) => (
                            <li key={camera.ip} className="break-words">
                              {camera.name}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </CollapsibleContent>
                </Collapsible>
                <CardFooter className="flex flex-col gap-1.5 p-3">
                  {permissions.includes(Permission.START_ALARM) && idle && (
                    <Button
                      data-no-dnd
                      data-testid={testId("activate")}
                      onClick={() => {
                        setSelectedGroupId(group.id)
                        setIsPinDialogOpen(true)
                      }}
                      disabled={isActivating[group.id]}
                      className="w-full bg-white text-zinc-800 hover:bg-zinc-200"
                    >
                      Activate Alarm
                    </Button>
                  )}
                  {permissions.includes(Permission.STOP_ALARM) && !idle && (
                    <Button
                      data-no-dnd
                      data-testid={testId("deactivate")}
                      onClick={() => {
                        setSelectedGroupId(group.id)
                        setIsPinDialogOpen(true)
                      }}
                      disabled={
                        isDeactivating[group.id] || group.status === DeviceGroupStatus.WAITING_TO_START_LISTENING
                      }
                      className="w-full bg-white text-zinc-800 hover:bg-zinc-200"
                    >
                      {group.status === DeviceGroupStatus.WAITING_TO_START_LISTENING
                        ? "Activating..."
                        : "Deactivate Alarm"}
                    </Button>
                  )}
                </CardFooter>
              </Card>
            )
          }}
        />
      )}
      <Dialog
        open={isPinDialogOpen}
        onOpenChange={(open) => {
          setIsPinDialogOpen(open)
          if (!open) setPin("")
        }}
      >
        <DialogContent className="bg-zinc-800 text-zinc-50">
          <DialogHeader>
            <DialogTitle>{"Enter PIN"}</DialogTitle>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              setIsPinDialogOpen(false)
              setPin("") // Clear the PIN after submission
              if (selectedGroupId) {
                if (deviceGroups?.find((g) => g.id === selectedGroupId)?.status === DeviceGroupStatus.IDLE) {
                  handleActivateAlarm(selectedGroupId)
                } else {
                  handleDeactivateAlarm(selectedGroupId)
                }
              }
            }}
          >
            <div className="relative">
              <input
                type="password"
                name="pin-fake"
                autoComplete="new-password"
                className="absolute -z-10 opacity-0"
                tabIndex={-1}
                aria-hidden="true"
              />
              <Input
                type="text"
                inputMode="numeric"
                placeholder="Enter PIN"
                value={pin}
                onChange={(e) => {
                  const value = e.target.value.replace(/\D/g, "")
                  if (value.length > 8) return
                  setPin(value)
                }}
                className="bg-zinc-700 text-zinc-50 border-zinc-600 mb-4"
                autoComplete="off"
                name="pin"
                key={isPinDialogOpen ? "open" : "closed"}
              />
            </div>
            <Button type="submit" className="w-full bg-zinc-700 text-zinc-50 hover:bg-zinc-600">
              {"Submit"}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
      <AlertDialog open={!!blockedSensors} onOpenChange={(open) => !open && setBlockedSensors(null)}>
        <AlertDialogContent className="bg-zinc-800 text-zinc-50">
          <AlertDialogHeader>
            <AlertDialogTitle>Cannot activate alarm</AlertDialogTitle>
            <AlertDialogDescription>
              The following sensors are currently open (HIGH) and are set to be checked on activation.
              Close them and try again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <ul className="list-disc pl-5 text-zinc-200 max-h-60 overflow-y-auto">
            {blockedSensors?.map((sensor) => (
              <li key={sensor.id}>
                {sensor.name}
                <span className="text-zinc-400 text-sm"> (pin {sensor.gpio_pin_number})</span>
              </li>
            ))}
          </ul>
          <AlertDialogFooter>
            <AlertDialogAction
              onClick={() => setBlockedSensors(null)}
              className="bg-zinc-700 text-zinc-50 hover:bg-zinc-600"
            >
              Close
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={!!errorMessage} onOpenChange={() => setErrorMessage(null)}>
        <AlertDialogContent className="bg-zinc-800 text-zinc-50">
          <AlertDialogHeader>
            <AlertDialogTitle>Error</AlertDialogTitle>
            <AlertDialogDescription>{errorMessage}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction
              onClick={() => setErrorMessage(null)}
              className="bg-zinc-700 text-zinc-50 hover:bg-zinc-600"
            >
              OK
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}