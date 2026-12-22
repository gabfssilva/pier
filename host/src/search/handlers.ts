import { SearchRpcs } from '@pier/protocol'
import { Effect, Layer } from 'effect'
import { Search } from './Search.ts'

/** Every RPC of `SearchRpcs`. */
export const SearchHandlers = SearchRpcs.toLayer(
  Effect.gen(function* () {
    const search = yield* Search
    return SearchRpcs.of({
      Search: ({ query }) => search.search(query),
    })
  }),
).pipe(Layer.provide(Search.layer))
