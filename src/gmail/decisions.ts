import { collection, deleteDoc, doc, onSnapshot, serverTimestamp, setDoc, type Firestore, type DocumentReference, type DocumentData } from 'firebase/firestore'
import { db } from '../firebase'

export function watchDecisions(uid: string, receive: (ids: Map<string, string>) => void, fail: () => void) {
  if (!db) throw new Error('Database unavailable')
  return onSnapshot(collection(db, 'users', uid, 'mailDecisions'), snapshot => {
    receive(new Map(snapshot.docs.map(d => [d.id, d.data().outcome])))
  }, fail)
}

export function restore(uid: string, key: string) {
  if (!db) throw new Error('Database unavailable')
  return deleteDoc(doc(db, 'users', uid, 'mailDecisions', key))
}

export function dismiss(uid: string, key: string) {
  if (!db) throw new Error('Database unavailable')
  return setDoc(doc(db, 'users', uid, 'mailDecisions', key), { outcome: 'skipped', createdAt: serverTimestamp() })
}

// Create-only rules make the entire ledger commit fail on a simultaneous
// second import, even across different devices, target dues or action types.
export function markImported(database: Firestore, writer: { set(ref: DocumentReference, data: DocumentData): unknown }, uid: string, key?: string) {
  if (key) writer.set(doc(database, 'users', uid, 'mailDecisions', key), {
    outcome: 'added', createdAt: serverTimestamp(),
  })
}
