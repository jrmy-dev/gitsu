import { useReveal } from "./hooks/useReveal";
import Nav from "./components/Nav";
import Hero from "./components/Hero";
import FeaturesSection from "./components/FeaturesSection";
import AISection from "./components/AISection";
import ShowcaseSection from "./components/ShowcaseSection";
import StatsSection from "./components/StatsSection";
import CompareSection from "./components/CompareSection";
import FAQSection from "./components/FAQSection";
import FinalCTA from "./components/FinalCTA";
import Footer from "./components/Footer";

export default function App() {
  useReveal();

  return (
    <>
      <div className="bg-grid"/>
      <div className="bg-glow"/>
      <Nav/>
      <main>
        <Hero/>
        <div id="features"><FeaturesSection/></div>
        <div id="ai"><AISection/></div>
        <div id="showcase"><ShowcaseSection/></div>
        <StatsSection/>
        <div id="compare"><CompareSection/></div>
        <div id="faq"><FAQSection/></div>
        <FinalCTA/>
      </main>
      <Footer/>
    </>
  );
}
