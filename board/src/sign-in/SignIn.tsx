import { useState } from 'react'
import type { User } from '@/api'
import { CodeForm } from '@/sign-in/CodeForm'
import { EmailForm } from '@/sign-in/EmailForm'

export function SignIn({ onSignedIn }: { onSignedIn: (user: User) => void }) {
  const [email, setEmail] = useState('')
  const [challenge, setChallenge] = useState<string | null>(null)

  if (challenge === null) {
    return (
      <EmailForm
        initialEmail={email}
        onSent={(sentTo, newChallenge) => {
          setEmail(sentTo)
          setChallenge(newChallenge)
        }}
      />
    )
  }
  return (
    <CodeForm
      email={email}
      challenge={challenge}
      onSignedIn={onSignedIn}
      onStartAgain={() => setChallenge(null)}
    />
  )
}
