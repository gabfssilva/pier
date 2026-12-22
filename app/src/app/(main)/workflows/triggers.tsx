import { useLocalSearchParams } from 'expo-router'
import { TriggersPage } from '../../../ui/workflows/TriggersPage.tsx'

/** `/workflows/triggers`, or `/workflows/triggers?trigger=<id>` to open on one trigger. */
export default function TriggersScreen() {
  const { trigger } = useLocalSearchParams<{ trigger?: string }>()
  return <TriggersPage triggerId={trigger ?? null} />
}
