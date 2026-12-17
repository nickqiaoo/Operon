import { Navbar } from './components/Navbar'
import { Footer } from './components/Footer'
import { BackToTop } from './components/BackToTop'
import { EnvironmentsSection } from './components/EnvironmentsSection'
import { HeroSection } from './components/HeroSection'
import { AdaptersSection } from './components/AdaptersSection'
import { ProjectsSection } from './components/ProjectsSection'
import { BotsSection } from './components/BotsSection'
import { IntelligentUiSection } from './components/IntelligentUiSection'
import { ExternalAgentSection } from './components/ExternalAgentSection'
import { WorkflowSection } from './components/WorkflowSection'
import { TasksSection } from './components/TasksSection'
import { SddSection } from './components/SddSection'
import { PluginsSection } from './components/PluginsSection'
import { BrowserComputerSection } from './components/BrowserComputerSection'
import { ChannelsSection } from './components/ChannelsSection'
import { MemorySection } from './components/MemorySection'
import { MobileSection } from './components/MobileSection'
import { SiteAdaptersSection } from './components/SiteAdaptersSection'
import { FeaturesSection } from './components/FeaturesSection'
import { DownloadSection } from './components/DownloadSection'

/**
 * One continuous document, scrolled natively. Sections alternate between the
 * reading surface and the one-step-greyer sidebar tone (see `Section`), which
 * is what separates them — not glows or per-section colours.
 */
function App() {
  return (
    <>
      <Navbar />

      <main>
        <HeroSection />
        <ProjectsSection />
        <BotsSection />
        <EnvironmentsSection />
        <ExternalAgentSection />
        <AdaptersSection />
        <ChannelsSection />
        <IntelligentUiSection />
        <TasksSection />
        <SddSection />
        <PluginsSection />
        <MobileSection />
        <SiteAdaptersSection />
        <WorkflowSection />
        <BrowserComputerSection />
        <MemorySection />
        <FeaturesSection />
        <DownloadSection />
      </main>

      <Footer />
      <BackToTop />
    </>
  )
}

export default App
