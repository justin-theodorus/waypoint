import { useState } from 'react'
import type { User } from '@/api'
import { type AskedCode, readAskedCode, saveAskedCode } from '@/sign-in/askedCode'
import { CodeForm } from '@/sign-in/CodeForm'
import { EmailForm } from '@/sign-in/EmailForm'

interface Props {
  /** Whoever was signed in before, if anyone. */
  email?: string
  onSignedIn: (user: User) => void
}

export function SignIn({ email: lastEmail = '', onSignedIn }: Props) {
  const [asked, setAsked] = useState(readAskedCode)
  const [email, setEmail] = useState(asked?.email ?? lastEmail)

  function waitFor(code: AskedCode | null) {
    saveAskedCode(code)
    setAsked(code)
  }

  if (asked === null) {
    return (
      <EmailForm
        initialEmail={email}
        onSent={(sentTo, challenge) => {
          setEmail(sentTo)
          waitFor({ email: sentTo, challenge })
        }}
      />
    )
  }
  return (
    <CodeForm
      email={asked.email}
      challenge={asked.challenge}
      onSignedIn={(user) => {
        saveAskedCode(null)
        onSignedIn(user)
      }}
      onStartAgain={() => waitFor(null)}
    />
  )
}
