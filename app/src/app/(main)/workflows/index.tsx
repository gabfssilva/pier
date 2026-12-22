import { useLocalSearchParams } from 'expo-router'
import { WorkflowsPage } from '../../../ui/workflows/WorkflowsPage.tsx'

/** `/workflows`, or `/workflows?workflow=<file>&run=<id>` to open on one run. */
export default function WorkflowsScreen() {
  const { workflow, run } = useLocalSearchParams<{ workflow?: string; run?: string }>()
  return <WorkflowsPage workflowId={workflow ?? null} runId={run ?? null} />
}
