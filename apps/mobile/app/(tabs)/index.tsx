import { Link } from 'expo-router';
import { Pressable } from 'react-native';
import { useApp } from '../../src/state';
import { ago, Card, H1, H2, P, Pill, Screen } from '../../src/ui';

function Item({ href, title, note }: { href: string; title: string; note: string }) {
  return (
    <Link href={href as never} asChild>
      <Pressable accessibilityRole="link" accessibilityLabel={`${title}. ${note}`}>
        <Card>
          <H2>{title}</H2>
          <P muted>{note}</P>
        </Card>
      </Pressable>
    </Link>
  );
}

export default function Today() {
  const { data, fetchedAt, counts, offline } = useApp();
  const empty = !data || (data.sections.length + data.hostels.length + data.trips.length + data.venues.length + data.gatePasses.length === 0);
  return (
    <Screen>
      <H1>{data ? `Hello, ${data.person.name}` : 'Today'}</H1>
      <P muted>School data on this phone: {ago(fetchedAt)}.{offline ? ' No connection right now.' : ''}</P>
      {counts.pending > 0 ? <Pill tone="warn" text={`${counts.pending} waiting to send`} /> : null}
      {data?.sections.map((x) => <Item key={x.id} href={`/attendance/${x.id}`} title={`Attendance: ${x.class} ${x.section}`} note={`${x.students.length} students`} />)}
      {data?.hostels.map((x) => <Item key={x.id} href={`/rollcall/${x.id}`} title={`Roll call: ${x.name}`} note={`${x.residents.length} residents`} />)}
      {data?.trips.map((x) => <Item key={x.id} href={`/trip/${x.id}`} title={`Bus: ${x.route} ${x.direction.toLowerCase()}`} note={`${x.students.length} children · ${x.status.toLowerCase()}`} />)}
      {data?.venues.map((x) => <Item key={x.id} href={`/meals/${x.id}`} title={`Meals: ${x.name}`} note={`${x.subscribers.length} signed up`} />)}
      {data && data.gatePasses.length > 0 ? <Item href="/gate" title="Gate passes" note={`${data.gatePasses.length} usable now`} /> : null}
      {empty ? (
        <Card>
          <H2>Nothing to do on this phone</H2>
          <P muted>This version of the app covers attendance, hostel roll call, the school bus, meals and the gate. For anything else, use the school website.</P>
        </Card>
      ) : null}
    </Screen>
  );
}
