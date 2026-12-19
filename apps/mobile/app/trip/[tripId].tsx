import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { ApiError, api } from '../../src/api';
import { Job } from '../../src/screens/detail';
import { useApp } from '../../src/state';
import { Btn, Card, Choice, color, P } from '../../src/ui';

type Kind = 'BOARDED' | 'ALIGHTED' | 'NO_SHOW';
const words: Record<Kind, string> = { BOARDED: 'On the bus', ALIGHTED: 'Got off', NO_SHOW: 'Did not come' };

export default function Trip() {
  const { tripId } = useLocalSearchParams<{ tripId: string }>();
  const { data, enqueue, token, syncNow } = useApp();
  const trip = data?.trips.find((t) => t.id === tripId);
  const [local, setLocal] = useState<Record<string, Kind>>({});

  /** Starting and ending a trip need the school to answer, so they are not queued. */
  const online = async (job: (t: string) => Promise<unknown>, done: string) => {
    const t = token();
    if (!t) return;
    try {
      await job(t);
      await syncNow();
      Alert.alert(done);
    } catch (e) {
      Alert.alert(e instanceof ApiError ? e.message : 'There is no connection. Try again when you have a signal.');
    }
  };

  return (
    <Job title={trip ? `${trip.route} ${trip.direction.toLowerCase()}` : 'Bus'} found={!!trip}>
      {trip ? (
        <>
          <P muted>Trip is {trip.status.toLowerCase()}. Children are marked even with no signal.</P>
          {trip.status === 'SCHEDULED' ? <Btn label="Start trip" onPress={() => void online((t) => api.startTrip(t, trip.id), 'Trip started')} /> : null}
          {trip.students.map((st) => {
            const m = local[st.id] ?? (st.mark as Kind | null);
            return (
              <Card key={st.id}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  <Text style={{ fontSize: 17, color: color.ink, flex: 1 }}>{st.name}</Text>
                  <Text style={{ color: color.muted }}>{st.stop}</Text>
                </View>
                <Choice<Kind> value={m} onChange={(kind) => { setLocal((x) => ({ ...x, [st.id]: kind })); void enqueue('TRIP_BOARDING', { tripId: trip.id, studentId: st.id, kind }); }} options={(Object.keys(words) as Kind[]).map((k) => ({ value: k, label: words[k] }))} />
              </Card>
            );
          })}
          {trip.status === 'LIVE' ? <Btn label="End trip (bus checked empty)" onPress={() => void online((t) => api.endTrip(t, trip.id, true), 'Trip ended')} /> : null}
        </>
      ) : null}
    </Job>
  );
}
