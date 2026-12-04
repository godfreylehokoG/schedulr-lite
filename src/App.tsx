import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import Index from "./pages/Index";
import ManageBooking from "./pages/ManageBooking";
import NotFound from "./pages/NotFound";
import FindMyDoc from "./pages/FindMyDoc";
import Privacy from "./pages/Privacy";
import { enableDemoMode } from '@/lib/demo';

const queryClient = new QueryClient();

const App = () => (
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <Toaster />
      <Sonner />
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Navigate to="/book/zero-booker" replace />} />
          <Route path="/demo" element={<StartDemo />} />
          <Route path="/book/:slug" element={<Index mode="public" />} />
          <Route path="/manage/:token" element={<ManageBooking />} />
          <Route path="/find-my-doc" element={<FindMyDoc />} />
          <Route path="/privacy" element={<Privacy />} />
          <Route path="/privacy/:slug" element={<Privacy />} />
          <Route path="/owner" element={<Index mode="owner" />} />
          <Route path="/owner/:businessId" element={<Index mode="owner" />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </BrowserRouter>
    </TooltipProvider>
  </QueryClientProvider>
);

export default App;

function StartDemo() {
  const location = useLocation();
  if (typeof window !== 'undefined') enableDemoMode();
  return <Navigate to={new URLSearchParams(location.search).get('view') === 'patient' ? '/book/demo-practice' : '/owner'} replace />;
}
