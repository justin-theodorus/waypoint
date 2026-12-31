import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Benchmark } from '@/benchmark/Benchmark'
import '@/index.css'

const root = document.getElementById('root')
if (!root) throw new Error('benchmark.html has no #root element')

createRoot(root).render(
  <StrictMode>
    <Benchmark />
  </StrictMode>,
)
