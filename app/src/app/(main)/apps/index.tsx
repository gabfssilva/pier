import { useLocalSearchParams } from 'expo-router'
import { AppsPage } from '../../../ui/apps/AppsPage.tsx'

/** `/apps`, or `/apps?app=<id>` to open on one app. */
export default function AppsScreen() {
  const { app } = useLocalSearchParams<{ app?: string }>()
  return <AppsPage appId={app ?? null} />
}
