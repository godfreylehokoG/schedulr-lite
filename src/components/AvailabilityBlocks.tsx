import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { addDays } from 'date-fns';
import { CalendarOff, Loader2, Trash2 } from 'lucide-react';
import { AvailabilityBlock } from '@/types/booking';
import { api, toIsoDate } from '@/lib/api';
import { useBooking } from '@/contexts/BookingContext';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export function AvailabilityBlocks() {
  const { settings, refresh } = useBooking();
  const { toast } = useToast();
  const [blocks, setBlocks] = useState<AvailabilityBlock[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [date, setDate] = useState(toIsoDate(addDays(new Date(), 1)));
  const [startTime, setStartTime] = useState('09:00');
  const [endTime, setEndTime] = useState('17:00');
  const [label, setLabel] = useState('Unavailable');

  const load = useCallback(async () => {
    if (!settings.businessId) return;
    setLoading(true);
    try {
      setBlocks(await api.getAvailabilityBlocks(settings.businessId));
    } catch (error) {
      toast({ title: 'Could not load blocked times', description: error instanceof Error ? error.message : 'Please retry.', variant: 'destructive' });
    } finally { setLoading(false); }
  }, [settings.businessId, toast]);

  useEffect(() => { void load(); }, [load]);

  const addBlock = async (event: FormEvent) => {
    event.preventDefault();
    if (!settings.businessId) return;
    setSaving(true);
    try {
      await api.createAvailabilityBlock(settings.businessId, { date, startTime, endTime, label });
      await load();
      await refresh();
      toast({ title: 'Time blocked', description: 'Patients can no longer book during this time.' });
    } catch (error) {
      toast({ title: 'Could not block time', description: error instanceof Error ? error.message : 'Please retry.', variant: 'destructive' });
    } finally { setSaving(false); }
  };

  const removeBlock = async (blockId: string) => {
    if (!settings.businessId) return;
    try {
      await api.deleteAvailabilityBlock(settings.businessId, blockId);
      await load();
      await refresh();
    } catch (error) {
      toast({ title: 'Could not reopen time', description: error instanceof Error ? error.message : 'Please retry.', variant: 'destructive' });
    }
  };

  return <Card>
    <CardHeader><CardTitle className="flex items-center gap-2"><CalendarOff className="h-5 w-5" />Block time off</CardTitle><p className="text-sm text-muted-foreground">Use this for leave, breaks, or appointments scheduled outside Artemis.</p></CardHeader>
    <CardContent className="space-y-6">
      <form onSubmit={(event) => void addBlock(event)} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5 lg:items-end">
        <div><Label htmlFor="block-date">Date</Label><Input id="block-date" type="date" min={toIsoDate(new Date())} value={date} onChange={(event) => setDate(event.target.value)} required /></div>
        <div><Label htmlFor="block-start">From</Label><Input id="block-start" type="time" value={startTime} onChange={(event) => setStartTime(event.target.value)} required /></div>
        <div><Label htmlFor="block-end">Until</Label><Input id="block-end" type="time" value={endTime} onChange={(event) => setEndTime(event.target.value)} required /></div>
        <div><Label htmlFor="block-label">Reason</Label><Input id="block-label" value={label} onChange={(event) => setLabel(event.target.value)} maxLength={100} required /></div>
        <Button type="submit" disabled={saving}>{saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}Block time</Button>
      </form>
      <div className="space-y-2">
        {loading ? <p className="text-sm text-muted-foreground">Loading blocked times…</p> : blocks.length === 0 ? <p className="text-sm text-muted-foreground">No upcoming time off.</p> : blocks.map((block) => <div key={block.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
          <div><p className="font-medium">{block.label}</p><p className="text-sm text-muted-foreground">{formatClinicTime(block.startUtc, settings.timezone)} – {new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', timeZone: settings.timezone }).format(new Date(block.endUtc))} ({settings.timezone})</p></div>
          <Button type="button" size="sm" variant="outline" onClick={() => void removeBlock(block.id)} aria-label="Remove time off"><Trash2 className="mr-2 h-4 w-4" />Reopen</Button>
        </div>)}
      </div>
    </CardContent>
  </Card>;
}

function formatClinicTime(utc: string, timezone: string) {
  return new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: timezone }).format(new Date(utc));
}
