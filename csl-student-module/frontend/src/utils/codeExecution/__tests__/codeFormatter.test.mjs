import assert from 'node:assert/strict';
import test from 'node:test';
import { formatSourceCode } from '../codeFormatter.ts';

test('formatSourceCode handles messy Python indentation, spacing, comments, and strings cleanly', () => {
  const messyPython = [
    'def solve(n,arr):',
    '  total=0',
    '  for i in range(n):# loop elements',
    '        if arr[i]>0:',
    '          total+=arr[i]',
    '        else:',
    '          total-=1',
    '  msg="a=1+2 # keep me"',
    '  return total',
  ].join('\n');

  const res = formatSourceCode(messyPython, 'python');
  assert.equal(res.supported, true);
  assert.equal(res.empty, false);
  assert.equal(res.changed, true);

  assert.equal(
    res.formatted,
    [
      'def solve(n, arr):',
      '    total = 0',
      '    for i in range(n):  # loop elements',
      '        if arr[i] > 0:',
      '            total += arr[i]',
      '        else:',
      '            total -= 1',
      '    msg = "a=1+2 # keep me"',
      '    return total',
    ].join('\n')
  );
});

test('formatSourceCode handles Java classes, nested blocks, for-loops, generics, and else chains', () => {
  const messyJava =
    'public class Solution{public static void main(String[] args){Map<String,Integer> m=new HashMap<>();int sum=0;for(int i=0;i<5;i++){if(i%2==0){sum+=i;}else{sum-=1;}}System.out.println("x={1};"+sum);}}';

  const res = formatSourceCode(messyJava, 'java');
  assert.equal(res.supported, true);
  assert.equal(res.changed, true);

  assert.equal(
    res.formatted,
    [
      'public class Solution {',
      '    public static void main(String[] args) {',
      '        Map<String, Integer> m = new HashMap<>();',
      '        int sum = 0;',
      '        for (int i = 0; i < 5; i++) {',
      '            if (i % 2 == 0) {',
      '                sum += i;',
      '            } else {',
      '                sum -= 1;',
      '            }',
      '        }',
      '        System.out.println("x={1};" + sum);',
      '    }',
      '}',
    ].join('\n')
  );
});

test('formatSourceCode handles empty editors and incomplete/invalid syntax without losing code', () => {
  const emptyRes = formatSourceCode('   \n\t  ', 'python');
  assert.equal(emptyRes.empty, true);
  assert.equal(emptyRes.changed, false);

  const incompletePy = 'def broken(a,b):\nreturn a+b';
  const pyRes = formatSourceCode(incompletePy, 'python');
  assert.equal(pyRes.supported, true);
  assert.match(pyRes.formatted, /def broken\(a, b\):/);
  assert.match(pyRes.formatted, /return a \+ b/);

  const incompleteJava = 'class Test {\nint x=1\nif(x>0){\n';
  const javaRes = formatSourceCode(incompleteJava, 'java');
  assert.equal(javaRes.supported, true);
  assert.match(javaRes.formatted, /class Test \{/);
  assert.match(javaRes.formatted, /int x = 1/);
  assert.match(javaRes.formatted, /if \(x > 0\) \{/);
});
