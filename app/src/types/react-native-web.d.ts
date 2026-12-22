import 'react-native'

declare module 'react-native' {
  interface ViewProps {
    /** Rendered as `data-*` attributes by react-native-web; ignored on native. */
    dataSet?: Readonly<Record<string, string>>
  }
}
