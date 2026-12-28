'use client';

import React from 'react';
import { 
  Sparkles, 
  FileText, 
  BookOpen, 
  Lightbulb, 
  BarChart3, 
  Calculator, 
  FlaskConical, 
  Landmark, 
  Code, 
  Globe, 
  Bot,
  MessageSquare,
  ArrowRight
} from 'lucide-react';

interface GradieWelcomeProps {
  userName?: string;
  onSelectPrompt: (prompt: string) => void;
  onSelectAssistant: (assistantName: string, promptPrefix: string) => void;
}

export default function GradieWelcome({
  userName,
  onSelectPrompt,
  onSelectAssistant,
}: GradieWelcomeProps) {
  const suggestions = [
    {
      icon: <FileText className="w-4 h-4 text-blue-400" />,
      text: 'Résumer un document',
      prompt: 'Peux-tu me faire un résumé clair et synthétique du document que je vais te partager ?',
    },
    {
      icon: <BookOpen className="w-4 h-4 text-emerald-400" />,
      text: 'Expliquer un concept',
      prompt: 'Explique-moi ce concept de manière simple et pédagogique avec un exemple concret :',
    },
    {
      icon: <Lightbulb className="w-4 h-4 text-amber-400" />,
      text: 'Générer des idées',
      prompt: 'Aide-moi à trouver des idées originales et structurées pour :',
    },
    {
      icon: <BarChart3 className="w-4 h-4 text-purple-400" />,
      text: 'Analyser des données',
      prompt: 'Aide-moi à analyser et interpréter les données ou le tableau suivant :',
    },
  ];

  const assistants = [
    {
      id: 'maths',
      name: 'Mathématiques',
      icon: <Calculator className="w-4 h-4 text-cyan-400" />,
      emoji: '📐',
      color: 'from-cyan-500/20 to-blue-500/20 border-cyan-500/30 text-cyan-300',
      prefix: 'En tant qu\'expert en Mathématiques, aide-moi à résoudre ou comprendre :',
    },
    {
      id: 'francais',
      name: 'Français',
      icon: <BookOpen className="w-4 h-4 text-emerald-400" />,
      emoji: '📖',
      color: 'from-emerald-500/20 to-teal-500/20 border-emerald-500/30 text-emerald-300',
      prefix: 'En tant qu\'expert en Langue et Littérature française, révise ou explique :',
    },
    {
      id: 'sciences',
      name: 'Sciences',
      icon: <FlaskConical className="w-4 h-4 text-purple-400" />,
      emoji: '🔬',
      color: 'from-purple-500/20 to-pink-500/20 border-purple-500/30 text-purple-300',
      prefix: 'En tant qu\'assistant scientifique (Physique, Chimie, SVT), explique-moi :',
    },
    {
      id: 'histoire',
      name: 'Histoire-Géo',
      icon: <Landmark className="w-4 h-4 text-amber-400" />,
      emoji: '🏛️',
      color: 'from-amber-500/20 to-orange-500/20 border-amber-500/30 text-amber-300',
      prefix: 'En tant qu\'historien et géographe, présente-moi les faits ou repères sur :',
    },
    {
      id: 'informatique',
      name: 'Informatique',
      icon: <Code className="w-4 h-4 text-blue-400" />,
      emoji: '💻',
      color: 'from-blue-500/20 to-indigo-500/20 border-blue-500/30 text-blue-300',
      prefix: 'En tant qu\'expert en Informatique et Programmation, conseille-moi sur :',
    },
    {
      id: 'langues',
      name: 'Langues',
      icon: <Globe className="w-4 h-4 text-rose-400" />,
      emoji: '🌍',
      color: 'from-rose-500/20 to-red-500/20 border-rose-500/30 text-rose-300',
      prefix: 'En tant que tuteur en Langues vivantes, aide-moi à traduire ou pratiquer :',
    },
  ];

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col items-center px-3 py-6 sm:py-12 text-center">
      <div className="mb-5 grid size-14 place-items-center rounded-[20px] bg-white text-black"><Sparkles className="size-7"/></div>

      {/* Welcome Title */}
<h1 className="text-2xl sm:text-4xl tracking-tight font-semibold mb-2">
        Bonjour{userName ? ` ${userName.split(' ')[0]}` : ''}
      </h1>
<p className="text-white/70 text-base mb-8">Que veux-tu approfondir aujourd’hui ?</p>

      {/* Suggested Chips Section */}
      <div className="w-full mb-5 text-left">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-white/40 mb-2 px-1 flex items-center gap-1.5">
          <MessageSquare className="w-3.5 h-3.5" /> Pour commencer
        </p>
<div className="grid grid-cols-1 min-[420px]:grid-cols-2 gap-2">
          {suggestions.map((item, i) => (
            <button
              key={i}
              onClick={() => onSelectPrompt(item.prompt)}
className="flex min-h-14 items-center gap-3 rounded-2xl bg-neutral-900 border border-neutral-800 hover:border-neutral-400 p-3.5 transition text-left group"
            >
              <div className="p-1.5 rounded-lg bg-white/5 group-hover:bg-white/10 shrink-0">
                {item.icon}
              </div>
              <div className="flex-1 min-w-0">
<p className="text-sm font-medium leading-snug">
                  {item.text}
                </p>
              </div>
              <ArrowRight className="w-3.5 h-3.5 text-white/20 group-hover:text-white/70 group-hover:translate-x-0.5 transition-all shrink-0" />
            </button>
          ))}
        </div>
      </div>

      {/* Specialized Assistants Section */}
      <div className="w-full mb-4 text-left">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-white/40 mb-2 px-1 flex items-center gap-1.5">
          <Bot className="w-3.5 h-3.5" /> Assistants spécialisés
        </p>
<div className="flex flex-wrap gap-2">
          {assistants.map((ast) => (
            <button
              key={ast.id}
              onClick={() => onSelectAssistant(ast.name, ast.prefix)}
className="rounded-full border border-white/20 bg-black px-4 min-h-11 text-white/90 flex items-center gap-2 hover:bg-neutral-800"
            >
{ast.icon}<span className="text-sm">{ast.name}</span>
            </button>
          ))}
        </div>
      </div>


    </div>
  );
}
