// Excalidraw draws on a canvas, which jsdom lacks. The view's tests use this stand-in (test-setup.ts):
// it holds the scene, reports it through onChange after every load or change as the editor does,
// and lets a test draw (`boards`).
import { useEffect, useRef, useState } from 'react'

export interface FakeElement { id: string; type: string; version: number; [field: string]: unknown }
export interface FakeBoard {
  elements: () => FakeElement[]
  viewMode: () => boolean
  /** A change the person makes: the scene after it. */
  draw: (change: (elements: FakeElement[]) => FakeElement[]) => void
}
/** The mounted editors, newest last. */
export const boards: FakeBoard[] = []

/** The fake view sits at the origin at zoom 1. */
export const viewportCoordsToSceneCoords = ({ clientX, clientY }: { clientX: number; clientY: number }) => ({ x: clientX, y: clientY })

export const CaptureUpdateAction = { IMMEDIATELY: 'IMMEDIATELY', EVENTUALLY: 'EVENTUALLY', NEVER: 'NEVER' } as const

/** Shapes with their labels as bound text, arrows bound to both ends; ids kept. */
export function convertToExcalidrawElements(skeletons: any[]): FakeElement[] {
  return skeletons.flatMap(({ label, start, end, ...rest }) => {
    const id: string = rest.id ?? `a-${start?.id}-${end?.id}`
    const shape: FakeElement = { ...rest, id, version: 1, ...(start ? { startBinding: { elementId: start.id }, endBinding: { elementId: end.id } } : {}) }
    return label ? [shape, { id: `${id}-text`, type: 'text', containerId: id, text: label.text, originalText: label.text, version: 1 }] : [shape]
  })
}

export function Excalidraw(props: any) {
  const [elements, setElements] = useState<FakeElement[]>(() => props.initialData?.elements ?? [])
  const latest = useRef({ props, elements })
  latest.current = { props, elements }
  useEffect(() => {
    props.excalidrawAPI?.({ updateScene: ({ elements: next }: { elements: FakeElement[] }) => setElements(next), getSceneElements: () => latest.current.elements, scrollToContent: () => {}, refresh: () => {},
      getAppState: () => ({ viewModeEnabled: !!latest.current.props.viewModeEnabled, selectedElementIds: {}, activeTool: { type: 'selection' }, zoom: { value: 1 }, scrollX: 0, scrollY: 0, editingTextElement: null, newElement: null }) })
    const board: FakeBoard = { elements: () => latest.current.elements, viewMode: () => !!latest.current.props.viewModeEnabled, draw: change => setElements(change) }
    boards.push(board)
    return () => { boards.splice(boards.indexOf(board), 1) }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { latest.current.props.onChange?.(elements, {}, {}) }, [elements])
  return <div className="excalidraw" data-testid="excalidraw" data-view-mode={props.viewModeEnabled || undefined}>
    {elements.filter(element => !element.isDeleted && typeof element.text === 'string').map(element => <span key={element.id} data-element={element.id}>{element.text as string}</span>)}
  </div>
}
