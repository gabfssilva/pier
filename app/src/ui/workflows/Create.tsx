import { useAtomValue } from '@effect/atom-react'
import type { ThreadGuide } from '@pier/protocol'
import { Option } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { useState } from 'react'
import { sidebarAtom } from '../../state/atoms.ts'
import { FolderPicker, NewComposer } from '../NewComposer.tsx'

const COPY = {
  workflow: {
    title: 'New workflow',
    placeholder: 'Describe a workflow…',
    examples: [
      "Summarize yesterday's commits every weekday",
      'Review the diff on every push',
      'Draft release notes on /release',
    ],
  },
  trigger: {
    title: 'New trigger',
    placeholder: 'Describe when something should run…',
    examples: [
      'Check for outdated dependencies every Monday',
      'Check the links when docs/ changes',
      'List what changed when a thread finishes',
    ],
  },
} as const satisfies Record<
  ThreadGuide,
  { readonly title: string; readonly placeholder: string; readonly examples: readonly string[] }
>

/** Creating a workflow or a trigger: a thread in the project picked, with pi told how to write it. */
export function Create({ guide }: { readonly guide: ThreadGuide }) {
  const sidebar = Option.getOrNull(AsyncResult.value(useAtomValue(sidebarAtom)))
  const projects = sidebar?.projects ?? []
  const [picked, setPicked] = useState<string | null>(null)
  const current = projects.find((project) => project.path === picked) ?? projects[0] ?? null
  const copy = COPY[guide]
  return (
    <div className="pier-new wf-new">
      <div className="pier-new-col">
        <h2 className="wf-new-title pd-up">{copy.title}</h2>
        <div className="pier-new-bar">
          <FolderPicker current={current} folders={projects} onPick={setPicked} />
        </div>
        {current === null ? null : (
          <div className="wf-new-box pd-up">
            <NewComposer
              path={current.path}
              where="local"
              branch={null}
              placeholder={copy.placeholder}
              guide={guide}
              examples={copy.examples}
            />
          </div>
        )}
      </div>
    </div>
  )
}
