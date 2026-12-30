import { queryOptions } from '@tanstack/react-query'
import type { SshEnvironmentProfile, SshHostKeyChallenge } from '@shared/ssh-environment'
import { requestVia, type ApiTransport } from './api-client'
import { sshEnvironmentKeys } from './ssh-environment-queries'

const endpoint = '/ssh-environments'
export type SshEnvironmentInput = Omit<SshEnvironmentProfile, 'id'> & { password?: string }

export const sshEnvironmentsQuery = (transport: ApiTransport) =>
  queryOptions({
    queryKey: sshEnvironmentKeys.all,
    queryFn: () => requestVia<SshEnvironmentProfile[]>(transport, endpoint),
    staleTime: 30_000,
  })

export function saveSshEnvironment(id: string, profile: SshEnvironmentInput, transport: ApiTransport) {
  return requestVia<SshEnvironmentProfile | SshHostKeyChallenge>(transport, `${endpoint}/${id}`, {
    method: 'PUT',
    body: JSON.stringify(profile),
  })
}

export function deleteSshEnvironment(id: string, transport: ApiTransport) {
  return requestVia<{ success: boolean }>(transport, `${endpoint}/${id}`, { method: 'DELETE' })
}

export function testSshEnvironment(id: string, profile: SshEnvironmentInput, transport: ApiTransport) {
  return requestVia<{ success: true; fingerprint: string } | SshHostKeyChallenge>(transport, `${endpoint}/test`, {
    method: 'POST',
    body: JSON.stringify({ ...profile, id }),
  })
}
