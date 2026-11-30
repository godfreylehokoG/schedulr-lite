import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { MapPin, Navigation, Phone, Search, Stethoscope } from 'lucide-react';
import { DoctorListing } from '@/types/booking';
import { api } from '@/lib/api';
import { AppNavbar } from '@/components/AppNavbar';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';

export default function FindMyDoc() {
  const [query, setQuery] = useState('');
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [location, setLocation] = useState<{ latitude: number; longitude: number }>();
  const [doctors, setDoctors] = useState<DoctorListing[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    api.findDoctors(submittedQuery, location).then((results) => {
      if (active) setDoctors(results);
    }).catch((reason) => {
      if (active) setError(reason instanceof Error ? reason.message : 'Doctors could not be loaded.');
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [submittedQuery, location]);

  const requestLocation = () => {
    if (!navigator.geolocation) {
      setError('Location search is not available in this browser. Search by city instead.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => { setError(''); setLocation({ latitude: position.coords.latitude, longitude: position.coords.longitude }); },
      () => setError('We could not access your location. Search by city or specialty instead.'),
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 },
    );
  };

  return <div className="min-h-screen bg-background">
    <AppNavbar />
    <main className="px-4 py-10 sm:py-14">
    <div className="mx-auto max-w-4xl space-y-8">
      <header className="space-y-3">
        <div className="flex items-center gap-3"><span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-accent text-primary"><Stethoscope className="h-6 w-6" /></span><div><p className="text-sm font-semibold uppercase tracking-wide text-primary">Find My Doc</p><h1 className="text-3xl font-semibold sm:text-4xl">Find a doctor near you</h1></div></div>
        <p className="max-w-2xl text-muted-foreground">Search listed practices by clinician, specialty, or area, then book directly online.</p>
      </header>

      <form className="flex flex-col gap-3 sm:flex-row" onSubmit={(event) => { event.preventDefault(); setError(''); setSubmittedQuery(query.trim()); }}>
        <div className="relative flex-1"><Search className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" /><Input className="pl-9" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Doctor, specialty, city or province" aria-label="Search doctors" /></div>
        <Button type="submit">Search</Button>
        <Button type="button" variant="outline" onClick={requestLocation}><Navigation className="mr-2 h-4 w-4" />Use my location</Button>
      </form>

      {error ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert> : null}
      {loading ? <p className="py-8 text-center text-muted-foreground">Finding practices…</p> : doctors.length === 0 ? <Card><CardContent className="py-12 text-center"><MapPin className="mx-auto mb-3 h-8 w-8 text-muted-foreground" /><p className="font-medium">No listed doctors found</p><p className="mt-1 text-sm text-muted-foreground">Try a nearby city or another specialty.</p></CardContent></Card> : <div className="grid gap-4 md:grid-cols-2">
        {doctors.map((doctor) => <Card key={doctor.slug} className="h-full"><CardContent className="flex h-full flex-col p-6">
          <p className="text-sm font-medium text-primary">{doctor.specialty || 'Medical practice'}</p>
          <h2 className="mt-1 text-xl font-semibold">{doctor.practitionerName || doctor.businessName}</h2>
          {doctor.practitionerName && doctor.businessName !== doctor.practitionerName ? <p className="text-sm text-muted-foreground">{doctor.businessName}</p> : null}
          {doctor.description ? <p className="mt-3 line-clamp-3 text-sm text-muted-foreground">{doctor.description}</p> : null}
          <div className="mt-4 space-y-2 text-sm text-muted-foreground">
            {[doctor.address, doctor.city, doctor.region].filter(Boolean).length ? <p className="flex items-start gap-2"><MapPin className="mt-0.5 h-4 w-4 shrink-0" />{[doctor.address, doctor.city, doctor.region].filter(Boolean).join(', ')}{doctor.distanceKm !== undefined ? <span className="whitespace-nowrap">· {doctor.distanceKm} km</span> : null}</p> : <p>Location details coming soon</p>}
            {doctor.practicePhone ? <a className="flex items-center gap-2 hover:text-foreground" href={`tel:${doctor.practicePhone}`}><Phone className="h-4 w-4" />{doctor.practicePhone}</a> : null}
          </div>
          <div className="mt-auto flex gap-2 pt-5"><Button asChild className="flex-1"><Link to={`/book/${doctor.slug}`}>View times & book</Link></Button>{doctor.address || doctor.city ? <Button asChild variant="outline" aria-label="Open directions"><a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([doctor.address, doctor.city, doctor.region].filter(Boolean).join(', '))}`} target="_blank" rel="noreferrer"><MapPin className="h-4 w-4" /></a></Button> : null}</div>
        </CardContent></Card>)}
      </div>}
      <footer className="flex flex-col gap-3 border-t pt-5 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between"><Link className="hover:text-foreground" to="/privacy">Privacy information</Link><span>Are you a clinician? <Link className="font-medium text-primary underline" to="/owner">Set up your practice</Link></span></footer>
    </div>
    </main>
  </div>;
}
