import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Job } from '../../src/screens/detail';
import { useApp } from '../../src/state';
import { Btn, Card, color, P } from '../../src/ui';

const statuses = ['PRESENT', 'ABSENT', 'LATE'] as const;
type Status = (typeof statuses)[number];
const label: Record<Status, string> = { PRESENT: 'Present', ABSENT: 'Absent', LATE: 'Late' };
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

export default function Attendance() {
  const { sectionId } = useLocalSearchParams<{ sectionId: string }>();
  const { data, enqueue } = useApp();
  const router = useRouter();
  const section = data?.sections.find((s) => s.id === sectionId);
  const [marks, setMarks] = useState<Record<string, Status>>({});
  const unmarked = section ? section.students.filter((s) => !marks[s.enrollmentId]).length : 0;

  return (
    <Job title={section ? `${section.class} ${section.section}` : 'Attendance'} found={!!section}>
      {section ? (
        <>
          <P muted>Tap a child to change. Saved on this phone first and sent when there is a connection.</P>
          <Btn kind="quiet" label="Mark everyone present" onPress={() => setMarks(Object.fromEntries(section.students.map((s) => [s.enrollmentId, 'PRESENT' as Status])))} />
          {section.students.map((st) => {
            const m = marks[st.enrollmentId];
            return (
              <Pressable key={st.enrollmentId} accessibilityRole="button" accessibilityLabel={`${st.name}: ${m ? label[m] : 'not marked'}`} onPress={() => setMarks((x) => ({ ...x, [st.enrollmentId]: statuses[(statuses.indexOf(x[st.enrollmentId] ?? 'LATE') + 1) % statuses.length]! }))}>
                <Card>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Text style={{ fontSize: 17, color: color.ink, flex: 1 }}>{st.rollNo ? `${st.rollNo}. ` : ''}{st.name}</Text>
                    <Text style={{ fontSize: 16, fontWeight: '700', color: m === 'ABSENT' ? color.bad : m ? color.ok : color.muted }}>{m ? label[m] : 'Not marked'}</Text>
                  </View>
                </Card>
              </Pressable>
            );
          })}
          <Btn label={unmarked > 0 ? `${unmarked} not marked yet` : 'Save attendance'} disabled={unmarked > 0} onPress={() => void enqueue('ATTENDANCE_REGISTER', { sectionId: section.id, date: today(), records: section.students.map((s) => ({ enrollmentId: s.enrollmentId, status: marks[s.enrollmentId]! })) }).then(() => router.back())} />
        </>
      ) : null}
    </Job>
  );
}
