import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

const COMPONENTS: Components = {
  code: ({ className, children }) =>
    className === undefined ? <code className="pd-code-inline">{children}</code> : <code>{children}</code>,
  pre: ({ children }) => <pre className="pd-code">{children}</pre>,
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  ),
}

/** pi's prose in the reading style: paragraphs, inline code and code blocks from the DS, no bubble. */
export function Markdown({ text }: { readonly text: string }) {
  return (
    <div className="pd-reply">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={COMPONENTS}>
        {text}
      </ReactMarkdown>
    </div>
  )
}
