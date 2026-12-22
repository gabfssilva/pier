import { useLocalSearchParams } from 'expo-router'
import { InboxPage } from '../../ui/inbox/InboxPage.tsx'

/** `/inbox`, or `/inbox?item=<id>` to open on one item, as a notification's Open does. */
export default function InboxScreen() {
  const { item } = useLocalSearchParams<{ item?: string }>()
  return <InboxPage key={item ?? ''} initial={item ?? null} />
}
