import { ToastProvider } from "./shared/ui/Toast";
import { AppShell } from "./app/AppShell";
import { DsGallery } from "./shared/ds/DsGallery";
import "./App.css";

const showDsGallery = import.meta.env.DEV && new URLSearchParams(window.location.search).has("ds-demo");

export default function App() {
  if (showDsGallery) return <DsGallery />;
  return (
    <ToastProvider>
      <AppShell />
    </ToastProvider>
  );
}
