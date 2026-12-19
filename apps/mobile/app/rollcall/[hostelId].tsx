import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Job } from '../../src/screens/detail';
import { useApp } from '../../src/state';
import { Btn, Card, Choice, color, P } from '../../src/ui';

const marks = ['PRESENT', 'ON_LEAVE', 'OUTING', 'SICK_BAY', 'MISSING'] as const;
type Mark = (typeof marks)[number];
const label: Record<Mark, string> = { PRESENT: 'Present', ON_LEAVE: 'On leave', OUTING: 'Outing', SICK_BAY: 'Sick bay', MISSING: 'MISSING' };
type Slot = 'MORNING' | 'EVENING' | 'NIGHT';
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const slotNow = (): Slot => {
  const h = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' }).format(new Date()));
  return h < 12 ? 'MORNING' : h < 20 ? 'EVENING' : 'NIGHT';
};

export default function RollCall() {
  const { hostelId } = useLocalSearchParams<{ hostelId: string }>();
  const { data, enqueue } = useApp();
  const router = useRouter();
  const hostel = data?.hostels.find((h) => h.id === hostelId);
  const [slot, setSlot] = useState<Slot>(slotNow());
  const [given, setGiven] = useState<Record<string, Mark>>({});
  const open = hostel ? hostel.residents.filter((r) => !given[r.admissionId]).length : 0;

  return (
    <Job title={hostel ? `Roll call: ${hostel.name}` : 'Roll call'} found={!!hostel}>
      {hostel ? (
        <>
          <Choice<Slot> value={slot} onChange={setSlot} options={[{ value: 'MORNING', label: 'Morning' }, { value: 'EVENING', label: 'Evening' }, { value: 'NIGHT', label: 'Night' }]} />
          <Btn kind="quiet" label="Mark everyone present" onPress={() => setGiven(Object.fromEntries(hostel.residents.map((r) => [r.admissionId, 'PRESENT' as Mark])))} />
          {hostel.residents.map((r) => {
            const m = given[r.admissionId];
            return (
              <Pressable key={r.admissionId} accessibilityRole="button" accessibilityLabel={`${r.name}: ${m ? label[m] : 'not marked'}`} onPress={() => setGiven((x) => ({ ...x, [r.admissionId]: marks[(marks.indexOf(x[r.admissionId] ?? 'MISSING') + 1) % marks.length]! }))}>
                <Card>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                    <Text style={{ fontSize: 17, color: color.ink, flex: 1 }}>{r.name}</Text>
                    <Text style={{ fontSize: 16, fontWeight: '700', color: m === 'MISSING' ? color.bad : m ? color.ok : color.muted }}>{m ? label[m] : 'Not marked'}</Text>
                  </View>
                </Card>
              </Pressable>
            );
          })}
          <P muted>Every child who lives here must be marked once. A missing child is reported to the Principal as soon as this reaches the school.</P>
          <Btn label={open > 0 ? `${open} not marked yet` : 'Save roll call'} disabled={open > 0} onPress={() => void enqueue('HOSTEL_ROLL_CALL', { hostelId: hostel.id, date: today(), slot, records: hostel.residents.map((r) => ({ admissionId: r.admissionId, status: given[r.admissionId]! })) }).then(() => router.back())} />
        </>
      ) : null}
    </Job>
  );
}
